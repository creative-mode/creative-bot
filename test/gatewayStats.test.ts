import { describe, expect, test } from "bun:test";
import { GatewayStats } from "../src/discord/gatewayStats.ts";

describe("GatewayStats", () => {
  test("starts empty", () => {
    const stats = new GatewayStats(() => 0);
    expect(stats.snapshot()).toEqual({
      uptimeSeconds: 0,
      sessions: 0,
      resumes: 0,
      disconnects: 0,
      reconnecting: 0,
      errors: 0,
      lastReadyAt: null,
      lastDisconnectAt: null,
      lastResumeAt: null,
    });
  });

  test("counts a drop followed by a resume", () => {
    let now = Date.UTC(2026, 0, 1);
    const stats = new GatewayStats(() => now);
    stats.ready();
    now += 60_000;
    stats.disconnected();
    stats.reconnectingStarted();
    now += 5_000;
    stats.resumed();
    now += 1_400;

    const snap = stats.snapshot();
    expect(snap.uptimeSeconds).toBe(66);
    expect(snap).toMatchObject({ sessions: 1, resumes: 1, disconnects: 1, reconnecting: 1, errors: 0 });
    expect(snap.lastReadyAt).toBe("2026-01-01T00:00:00.000Z");
    expect(snap.lastDisconnectAt).toBe("2026-01-01T00:01:00.000Z");
    expect(snap.lastResumeAt).toBe("2026-01-01T00:01:05.000Z");
  });

  test("a reconnect that cannot resume counts as a new session", () => {
    const stats = new GatewayStats(() => 0);
    stats.ready();
    stats.disconnected();
    stats.error();
    stats.ready();
    expect(stats.snapshot()).toMatchObject({ sessions: 2, resumes: 0, disconnects: 1, errors: 1 });
  });
});
