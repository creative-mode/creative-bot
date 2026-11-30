// Embeds and reply texts for PRs and issues (PLANO.md, section 6.1). Pure functions: the caller
// injects how a GitHub user is shown (`<@id>` when linked, profile link otherwise).

import type { APIEmbed } from "discord.js";

export interface GithubUser {
  login: string;
  id: number;
  html_url: string;
}

export interface GithubLabel {
  name: string;
}

export interface GithubPullRequest {
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft?: boolean;
  merged?: boolean;
  merged_by?: GithubUser | null;
  user: GithubUser;
  assignees?: GithubUser[];
  requested_reviewers?: GithubUser[];
  labels?: GithubLabel[];
  head: { ref: string };
  base: { ref: string };
  additions?: number;
  deletions?: number;
  changed_files?: number;
}

export interface GithubIssue {
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason?: string | null;
  user: GithubUser;
  assignees?: GithubUser[];
  labels?: GithubLabel[];
  pull_request?: unknown;
}

/** How to show a GitHub user in Discord. */
export type ShowUser = (user: GithubUser) => string;

export const COLORS = {
  open: 0x1f883d,
  draft: 0x59636e,
  merged: 0x8957e5,
  closed: 0xcf222e,
  notPlanned: 0x59636e,
} as const;

const SUMMARY_MAX = 350;
const FIELD_MAX = 1024;
const TITLE_MAX = 256;

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** Body summary: no HTML comments (PR templates), no runs of blank lines, truncated. */
export function summarize(body: string | null | undefined, max = SUMMARY_MAX): string {
  const clean = (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean ? truncate(clean, max) : "*Sem descrição.*";
}

/** Profile link, for users without a linked Discord account. */
export const profileLink: ShowUser = (user) => `[${user.login}](${user.html_url})`;

function people(users: GithubUser[] | undefined, show: ShowUser): string {
  return users && users.length > 0 ? truncate(users.map(show).join(", "), FIELD_MAX) : "—";
}

function labels(list: GithubLabel[] | undefined): string | undefined {
  return list && list.length > 0 ? truncate(list.map((l) => `\`${l.name}\``).join(" "), FIELD_MAX) : undefined;
}

export function pullRequestState(pr: GithubPullRequest): { label: string; color: number } {
  if (pr.merged) return { label: "Merged", color: COLORS.merged };
  if (pr.state === "closed") return { label: "Fechada", color: COLORS.closed };
  if (pr.draft) return { label: "Rascunho", color: COLORS.draft };
  return { label: "Aberta", color: COLORS.open };
}

export function issueState(issue: GithubIssue): { label: string; color: number } {
  if (issue.state === "open") return { label: "Aberta", color: COLORS.open };
  if (issue.state_reason === "not_planned") return { label: "Fechada (não planeada)", color: COLORS.notPlanned };
  return { label: "Fechada (concluída)", color: COLORS.merged };
}

export function renderPullRequest(pr: GithubPullRequest, repo: string, show: ShowUser): APIEmbed {
  const state = pullRequestState(pr);
  const fields: NonNullable<APIEmbed["fields"]> = [
    { name: "Estado", value: state.label, inline: true },
    { name: "Branch", value: truncate(`\`${pr.head.ref}\` → \`${pr.base.ref}\``, FIELD_MAX), inline: true },
  ];
  if (pr.additions !== undefined && pr.deletions !== undefined && pr.changed_files !== undefined) {
    const files = pr.changed_files === 1 ? "1 ficheiro" : `${pr.changed_files} ficheiros`;
    fields.push({ name: "Alterações", value: `+${pr.additions} −${pr.deletions} · ${files}`, inline: true });
  }
  fields.push(
    { name: "Quem fez", value: show(pr.user), inline: true },
    { name: "Quem fará", value: people(pr.assignees, show), inline: true },
    { name: "Quem revê", value: people(pr.requested_reviewers, show), inline: true },
  );
  const labelText = labels(pr.labels);
  if (labelText) fields.push({ name: "Labels", value: labelText });

  return {
    title: truncate(`PR #${pr.number}: ${pr.title}`, TITLE_MAX),
    url: pr.html_url,
    description: summarize(pr.body),
    color: state.color,
    fields,
    footer: { text: repo },
  };
}

export function renderIssue(issue: GithubIssue, repo: string, show: ShowUser): APIEmbed {
  const state = issueState(issue);
  const fields: NonNullable<APIEmbed["fields"]> = [
    { name: "Estado", value: state.label, inline: true },
    { name: "Quem abriu", value: show(issue.user), inline: true },
    { name: "Quem fará", value: people(issue.assignees, show), inline: true },
  ];
  const labelText = labels(issue.labels);
  if (labelText) fields.push({ name: "Labels", value: labelText });

  return {
    title: truncate(`Issue #${issue.number}: ${issue.title}`, TITLE_MAX),
    url: issue.html_url,
    description: summarize(issue.body),
    color: state.color,
    fields,
    footer: { text: repo },
  };
}

// Reply texts. Only review requests ping (the handler decides who); the rest are silent.

export const replies = {
  reviewRequested: (reviewer: string) => `🔍 ${reviewer}, foste chamado para rever esta PR.`,
  approved: (by: string) => `✅ ${by} aprovou.`,
  changesRequested: (by: string) => `🔁 ${by} pediu alterações.`,
  commented: (by: string, body: string) => `💬 ${by} comentou: ${truncate(summarize(body, 300), 300)}`,
  readyForReview: (by: string) => `👀 ${by} marcou a PR como pronta para revisão.`,
  merged: (by: string, base: string) => `🎉 Merge feito por ${by} em \`${base}\`.`,
  prClosed: (by: string) => `❌ ${by} fechou a PR sem merge.`,
  prReopened: (by: string) => `🔄 ${by} reabriu a PR.`,
  issueClosed: (by: string, notPlanned: boolean) => `${notPlanned ? "🚫" : "✅"} ${by} fechou a issue (${notPlanned ? "não planeada" : "concluída"}).`,
  issueReopened: (by: string) => `🔄 ${by} reabriu a issue.`,
  issueAssigned: (by: string, assignee: string) => `👤 ${by} atribuiu a issue a ${assignee}.`,
};
