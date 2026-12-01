// github_links: GitHub account ↔ Discord member. Lookups use the numeric github_id, which
// survives login renames (PLANO.md, section 6.1). Written by /vincular and /vincular-admin.

import type { Database } from "bun:sqlite";

export interface GithubLink {
  discordId: string;
  githubId: number;
  githubLogin: string;
  linkedAt: number;
}

export class GithubLinks {
  constructor(private readonly db: Database) {}

  discordIdFor(githubId: number): string | undefined {
    return (
      this.db.query<{ discord_id: string }, [number]>("SELECT discord_id FROM github_links WHERE github_id = ?").get(githubId)?.discord_id ??
      undefined
    );
  }

  get(discordId: string): GithubLink | undefined {
    return (
      this.db
        .query<GithubLink, [string]>(
          "SELECT discord_id AS discordId, github_id AS githubId, github_login AS githubLogin, linked_at AS linkedAt FROM github_links WHERE discord_id = ?",
        )
        .get(discordId) ?? undefined
    );
  }

  /**
   * Links a Discord member to a GitHub account, replacing the member's previous link and any other
   * member's link to the same GitHub account. Returns the Discord ID that lost that GitHub account, if any.
   */
  link(discordId: string, githubId: number, githubLogin: string, now = Date.now()): string | undefined {
    return this.db.transaction(() => {
      const previous = this.discordIdFor(githubId);
      this.db.query("DELETE FROM github_links WHERE discord_id = ? OR github_id = ?").run(discordId, githubId);
      this.db
        .query("INSERT INTO github_links (discord_id, github_id, github_login, linked_at) VALUES (?, ?, ?, ?)")
        .run(discordId, githubId, githubLogin, now);
      return previous !== undefined && previous !== discordId ? previous : undefined;
    })();
  }

  /** Returns false if there was nothing to unlink. */
  unlink(discordId: string): boolean {
    return this.db.query("DELETE FROM github_links WHERE discord_id = ?").run(discordId).changes > 0;
  }
}
