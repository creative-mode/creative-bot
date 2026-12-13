import type { Database } from "bun:sqlite";
import { deliveryEntityKey } from "./entityKey.ts";

export const DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredDelivery {
  id: string;
  event: string;
  payload: string;
}

export class DeliveryStore {
  constructor(private readonly db: Database) {}

  accept(id: string, event: string, payload: string, now = Date.now()): boolean {
    return this.db.transaction(() => {
      const result = this.db.query(`
        INSERT INTO deliveries (id, status, received_at, event, payload, entity_key)
        VALUES (?, 'processing', ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          event = coalesce(deliveries.event, excluded.event),
          entity_key = CASE WHEN deliveries.payload IS NULL THEN excluded.entity_key ELSE deliveries.entity_key END,
          payload = coalesce(deliveries.payload, excluded.payload), failed = 0
        WHERE deliveries.status = 'processing' AND (deliveries.payload IS NULL OR deliveries.failed = 1)
      `).run(id, now, event, payload, deliveryEntityKey(event, payload));
      return result.changes === 1;
    })();
  }

  next(): StoredDelivery | null {
    return this.db.query<StoredDelivery, []>(`
      SELECT queued.id, queued.event, queued.payload FROM deliveries AS queued
      WHERE queued.status = 'processing' AND queued.failed = 0 AND queued.payload IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM deliveries AS earlier
          WHERE earlier.status = 'processing' AND earlier.entity_key = queued.entity_key
            AND earlier.rowid < queued.rowid
        )
      ORDER BY queued.rowid LIMIT 1
    `).get();
  }

  complete(id: string, now = Date.now()): void {
    this.db.query("UPDATE deliveries SET status = 'done', received_at = ?, payload = NULL, event = NULL WHERE id = ?").run(now, id);
  }

  fail(id: string): void {
    this.db.query("UPDATE deliveries SET failed = 1 WHERE id = ?").run(id);
  }

  status(id: string): "processing" | "done" | undefined {
    return this.db.query<{ status: "processing" | "done" }, [string]>("SELECT status FROM deliveries WHERE id = ?").get(id)?.status;
  }

  countLegacy(): number {
    return this.db.query<{ count: number }, []>(
      "SELECT count(*) AS count FROM deliveries WHERE status = 'processing' AND payload IS NULL",
    ).get()!.count;
  }

  purge(now = Date.now()): number {
    return this.db.query("DELETE FROM deliveries WHERE status = 'done' AND received_at < ?").run(now - DELIVERY_RETENTION_MS).changes;
  }
}
