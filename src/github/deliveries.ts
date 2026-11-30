// Dedupe of GitHub deliveries by x-github-delivery (PLANO.md, section 6.1).
// A delivery is claimed as "processing", marked "done" on success and deleted on failure,
// so that a Redeliver from GitHub (same ID) is processed again.

import type { Database } from "bun:sqlite";

export const DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export class DeliveryStore {
  constructor(private readonly db: Database) {}

  /** Returns false if the delivery was already received (in progress or done). */
  claim(id: string, now = Date.now()): boolean {
    const result = this.db
      .query("INSERT OR IGNORE INTO deliveries (id, status, received_at) VALUES (?, 'processing', ?)")
      .run(id, now);
    return result.changes === 1;
  }

  complete(id: string): void {
    this.db.query("UPDATE deliveries SET status = 'done' WHERE id = ?").run(id);
  }

  /** Forget a failed delivery so a Redeliver is processed again. */
  release(id: string): void {
    this.db.query("DELETE FROM deliveries WHERE id = ?").run(id);
  }

  status(id: string): "processing" | "done" | undefined {
    return this.db.query<{ status: "processing" | "done" }, [string]>("SELECT status FROM deliveries WHERE id = ?").get(id)?.status;
  }

  /** Deletes deliveries older than the retention period. Returns how many were deleted. */
  purge(now = Date.now()): number {
    return this.db.query("DELETE FROM deliveries WHERE received_at < ?").run(now - DELIVERY_RETENTION_MS).changes;
  }
}
