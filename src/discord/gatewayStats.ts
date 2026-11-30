// Counts gateway connections, disconnections and reconnections, for /healthz and the 24-hour test (issue #8).

export interface GatewaySnapshot {
  /** Seconds since the process started. */
  uptimeSeconds: number;
  /** New sessions (first login, or a reconnect that could not resume). */
  sessions: number;
  /** Sessions resumed after a drop, without losing events. */
  resumes: number;
  disconnects: number;
  reconnecting: number;
  errors: number;
  lastReadyAt: string | null;
  lastDisconnectAt: string | null;
  lastResumeAt: string | null;
}

export class GatewayStats {
  private readonly startedAt: number;
  private sessions = 0;
  private resumes = 0;
  private disconnects = 0;
  private reconnecting = 0;
  private errors = 0;
  private lastReadyAt: number | null = null;
  private lastDisconnectAt: number | null = null;
  private lastResumeAt: number | null = null;

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  ready(): void {
    this.sessions++;
    this.lastReadyAt = this.now();
  }

  resumed(): void {
    this.resumes++;
    this.lastResumeAt = this.now();
  }

  disconnected(): void {
    this.disconnects++;
    this.lastDisconnectAt = this.now();
  }

  reconnectingStarted(): void {
    this.reconnecting++;
  }

  error(): void {
    this.errors++;
  }

  snapshot(): GatewaySnapshot {
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    return {
      uptimeSeconds: Math.floor((this.now() - this.startedAt) / 1000),
      sessions: this.sessions,
      resumes: this.resumes,
      disconnects: this.disconnects,
      reconnecting: this.reconnecting,
      errors: this.errors,
      lastReadyAt: iso(this.lastReadyAt),
      lastDisconnectAt: iso(this.lastDisconnectAt),
      lastResumeAt: iso(this.lastResumeAt),
    };
  }
}
