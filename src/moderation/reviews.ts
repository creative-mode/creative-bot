// mod_reviews: one moderation card per user at a time (PLANO.md, section 6.2). A card is created
// "pending" and resolved once by a moderator's button: banned, timeout or dismissed.

import type { Database } from "bun:sqlite";

export type ReviewStatus = "pending" | "banned" | "timeout" | "dismissed";

export interface Review {
  id: number;
  userId: string;
  status: ReviewStatus;
  /** The card in the log channel; undefined until it is sent. */
  messageId: string | undefined;
  createdAt: number;
}

type Row = { id: number; user_id: string; status: ReviewStatus; message_id: string | null; created_at: number };
const toReview = (r: Row): Review => ({ id: r.id, userId: r.user_id, status: r.status, messageId: r.message_id ?? undefined, createdAt: r.created_at });

export class ReviewStore {
  constructor(private readonly db: Database) {}

  create(userId: string, now = Date.now()): number {
    return this.db
      .query<{ id: number }, [string, number]>("INSERT INTO mod_reviews (user_id, status, created_at) VALUES (?, 'pending', ?) RETURNING id")
      .get(userId, now)!.id;
  }

  setMessage(id: number, messageId: string): void {
    this.db.query("UPDATE mod_reviews SET message_id = ? WHERE id = ?").run(messageId, id);
  }

  get(id: number): Review | undefined {
    const row = this.db.query<Row, [number]>("SELECT * FROM mod_reviews WHERE id = ?").get(id);
    return row ? toReview(row) : undefined;
  }

  /** The user's open card, if any. */
  pending(userId: string): Review | undefined {
    const row = this.db
      .query<Row, [string]>("SELECT * FROM mod_reviews WHERE user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1")
      .get(userId);
    return row ? toReview(row) : undefined;
  }

  /** Moves a pending card to its final status. False if it was no longer pending. */
  resolve(id: number, status: Exclude<ReviewStatus, "pending">): boolean {
    return this.db.query("UPDATE mod_reviews SET status = ? WHERE id = ? AND status = 'pending'").run(status, id).changes === 1;
  }

  /** Deletes a card whose message could not be sent, so the next strike tries again. */
  remove(id: number): void {
    this.db.query("DELETE FROM mod_reviews WHERE id = ?").run(id);
  }
}
