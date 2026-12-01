// onboarding: each new member's product selection and status. Lives in SQLite, so panels keep
// working after a restart (PLANO.md, section 6.3).

import type { Database } from "bun:sqlite";

export interface OnboardingState {
  selected: string[];
  status: "pending" | "completed";
}

export class OnboardingStore {
  constructor(private readonly db: Database) {}

  /** Starts (or restarts, for a member who left and came back) the onboarding. */
  start(userId: string): void {
    this.db
      .query(
        `INSERT INTO onboarding (user_id, selected_products, status) VALUES (?, '[]', 'pending')
         ON CONFLICT (user_id) DO UPDATE SET selected_products = '[]', status = 'pending'`,
      )
      .run(userId);
  }

  get(userId: string): OnboardingState | undefined {
    const row = this.db
      .query<{ selected_products: string; status: OnboardingState["status"] }, [string]>(
        "SELECT selected_products, status FROM onboarding WHERE user_id = ?",
      )
      .get(userId);
    return row ? { selected: JSON.parse(row.selected_products) as string[], status: row.status } : undefined;
  }

  select(userId: string, productIds: string[]): void {
    this.db
      .query(
        `INSERT INTO onboarding (user_id, selected_products, status) VALUES (?, ?, 'pending')
         ON CONFLICT (user_id) DO UPDATE SET selected_products = excluded.selected_products`,
      )
      .run(userId, JSON.stringify(productIds));
  }

  complete(userId: string): void {
    this.db.query("UPDATE onboarding SET status = 'completed' WHERE user_id = ?").run(userId);
  }
}
