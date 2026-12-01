// github_links: GitHub account ↔ Discord member. Lookups use the numeric github_id, which
// survives login renames (PLANO.md, section 6.1). /vincular (issue #11) writes to this table.

import type { Database } from "bun:sqlite";

export class GithubLinks {
  constructor(private readonly db: Database) {}

  discordIdFor(githubId: number): string | undefined {
    return (
      this.db.query<{ discord_id: string }, [number]>("SELECT discord_id FROM github_links WHERE github_id = ?").get(githubId)?.discord_id ??
      undefined
    );
  }
}
