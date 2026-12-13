// GitHub events → messages in the product channel (PLANO.md, section 6.1).
//
// One message per PR/issue: created on the first relevant event and edited on the following ones.
// Updates without a stored message don't create one. Replies go to the original message; only
// review_requested pings. Work is serialised per "repo#number", because `opened` and several
// `review_requested` arrive almost at once and would otherwise create duplicate messages.

import type { APIEmbed } from "discord.js";
import type { OutgoingMessage, PostGateway } from "../discord/gateway.ts";
import { KeyedLock } from "../util/keyedLock.ts";
import { log } from "../util/log.ts";
import { messageKey } from "./entityKey.ts";
import type { GithubEffects } from "./effects.ts";
import type { GithubMessageStore, StoredMessage } from "./messages.ts";
import {
  profileLink,
  renderIssue,
  renderPullRequest,
  replies,
  type GithubIssue,
  type GithubPullRequest,
  type GithubUser,
  type ShowUser,
} from "./render.ts";
import type { GithubEvent, GithubEventHandler } from "./routes.ts";

export interface GithubHandlerDeps {
  gateway: PostGateway;
  messages: GithubMessageStore;
  links: { discordIdFor(githubId: number): string | undefined };
  lock?: KeyedLock;
  effects?: GithubEffects;
}

/** What one event does to the PR/issue message. */
interface Plan {
  key: string;
  /** Fresh embed; undefined when the payload can't rebuild it (reviews), so the message is only replied to. */
  embed?: APIEmbed;
  /** Whether this event may create the message when there is none. */
  create: boolean;
  reply?: OutgoingMessage;
}

const PR_CREATE = new Set(["opened", "reopened", "ready_for_review", "review_requested"]);
const ISSUE_CREATE = new Set(["opened", "reopened", "assigned"]);

export { messageKey } from "./entityKey.ts";

export function createGithubHandler({ gateway, messages, links, effects, lock = new KeyedLock() }: GithubHandlerDeps): GithubEventHandler {
  const discordId = (user: GithubUser) => links.discordIdFor(user.id);
  const show: ShowUser = (user) => {
    const id = discordId(user);
    return id ? `<@${id}>` : profileLink(user);
  };
  const silent = (content: string): OutgoingMessage => ({ content });

  function pullRequestPlan(payload: Record<string, unknown>, repo: string): Plan | undefined {
    const action = payload.action as string;
    const pr = payload.pull_request as GithubPullRequest;
    const sender = payload.sender as GithubUser;
    if (action === "synchronize") return undefined;

    let reply: OutgoingMessage | undefined;
    switch (action) {
      case "review_requested": {
        const reviewer = payload.requested_reviewer as GithubUser | undefined;
        if (!reviewer) return undefined; // team requests are ignored: reviewers are people
        const id = discordId(reviewer);
        reply = id ? { content: replies.reviewRequested(`<@${id}>`), pingUserIds: [id] } : silent(replies.reviewRequested(profileLink(reviewer)));
        break;
      }
      case "ready_for_review":
        reply = silent(replies.readyForReview(show(sender)));
        break;
      case "reopened":
        reply = silent(replies.prReopened(show(sender)));
        break;
      case "closed":
        reply = silent(pr.merged ? replies.merged(show(pr.merged_by ?? sender), pr.base.ref) : replies.prClosed(show(sender)));
        break;
    }
    return {
      key: messageKey(repo, "pr", pr.number),
      embed: renderPullRequest(pr, repo, show),
      create: PR_CREATE.has(action),
      reply,
    };
  }

  function reviewPlan(payload: Record<string, unknown>, repo: string): Plan | undefined {
    if (payload.action !== "submitted") return undefined;
    const pr = payload.pull_request as GithubPullRequest;
    const review = payload.review as { state: string; body: string | null; user: GithubUser };
    const by = show(review.user);
    let content: string | undefined;
    switch (review.state.toLowerCase()) {
      case "approved":
        content = replies.approved(by);
        break;
      case "changes_requested":
        content = replies.changesRequested(by);
        break;
      case "commented":
        if (review.body?.trim()) content = replies.commented(by, review.body);
        break;
    }
    if (!content) return undefined;
    // Review payloads lack the PR stats, so the embed is not rebuilt here.
    return { key: messageKey(repo, "pr", pr.number), create: false, reply: silent(content) };
  }

  function issuePlan(payload: Record<string, unknown>, repo: string): Plan | undefined {
    const action = payload.action as string;
    const issue = payload.issue as GithubIssue;
    const sender = payload.sender as GithubUser;
    if (issue.pull_request) return undefined;

    let reply: OutgoingMessage | undefined;
    switch (action) {
      case "closed":
        reply = silent(replies.issueClosed(show(sender), issue.state_reason === "not_planned"));
        break;
      case "reopened":
        reply = silent(replies.issueReopened(show(sender)));
        break;
      case "assigned": {
        const assignee = payload.assignee as GithubUser | undefined;
        if (assignee) reply = silent(replies.issueAssigned(show(sender), show(assignee)));
        break;
      }
    }
    return {
      key: messageKey(repo, "issue", issue.number),
      embed: renderIssue(issue, repo, show),
      create: ISSUE_CREATE.has(action),
      reply,
    };
  }

  async function apply(plan: Plan, channelId: string, deliveryId: string): Promise<void> {
    const stored = messages.get(plan.key);
    let target: StoredMessage | undefined = stored;

    const replyIntent = effects?.get(deliveryId, "reply");
    if (replyIntent && plan.reply) {
      await effects!.apply(deliveryId, "reply", replyIntent.channel_id, plan.reply, replyIntent.target_id!);
      return;
    }

    const createIntent = effects?.get(deliveryId, "create");
    const editIntent = effects?.get(deliveryId, "edit");
    const editTarget = editIntent ? { channelId: editIntent.channel_id, messageId: editIntent.target_id! } : stored;
    if (!createIntent && editTarget && plan.embed) {
      const message = { embeds: [plan.embed] };
      const edited = effects
        ? await effects.apply(deliveryId, "edit", editTarget.channelId, message, editTarget.messageId)
        : await gateway.edit(editTarget.channelId, editTarget.messageId, message);
      if (edited) {
        target = editTarget;
        messages.touch(plan.key);
      } else {
        log.warn(`GitHub: a mensagem de ${plan.key} foi apagada; vou enviar uma nova.`);
        target = undefined;
      }
    }

    if (createIntent || !target) {
      if (!plan.embed) return;
      if (!createIntent && !editTarget && !plan.create) return;
      const destination = createIntent?.channel_id ?? channelId;
      const message = { embeds: [plan.embed] };
      const messageId = effects
        ? (await effects.apply(deliveryId, "create", destination, message))!
        : await gateway.send(destination, message);
      target = { channelId: destination, messageId };
      // A later delivery may have installed a replacement while this one was parked.
      if (!createIntent || !stored || stored.messageId === editIntent?.target_id || stored.messageId === messageId) {
        messages.set(plan.key, target);
      }
    }

    if (plan.reply) {
      if (effects) await effects.apply(deliveryId, "reply", target.channelId, plan.reply, target.messageId);
      else await gateway.reply(target.channelId, target.messageId, plan.reply);
    }
  }

  return async ({ name, payload, product, deliveryId }: GithubEvent) => {
    const repo = ((payload.repository as { full_name: string }).full_name ?? "").toLowerCase();
    const plan =
      name === "pull_request" ? pullRequestPlan(payload, repo) : name === "pull_request_review" ? reviewPlan(payload, repo) : issuePlan(payload, repo);
    if (!plan) return;
    await lock.run(plan.key, () => apply(plan, product.githubChannelId, deliveryId));
  };
}
