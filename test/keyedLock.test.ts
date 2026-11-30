import { describe, expect, test } from "bun:test";
import { KeyedLock } from "../src/util/keyedLock.ts";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe("KeyedLock", () => {
  test("runs work for the same key one at a time, in order", async () => {
    const lock = new KeyedLock();
    const events: string[] = [];
    const job = (name: string, ms: number) =>
      lock.run("repo#1", async () => {
        events.push(`start ${name}`);
        await tick(ms);
        events.push(`end ${name}`);
        return name;
      });

    const results = await Promise.all([job("a", 15), job("b", 1), job("c", 5)]);
    expect(results).toEqual(["a", "b", "c"]);
    expect(events).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
  });

  test("different keys run concurrently", async () => {
    const lock = new KeyedLock();
    let running = 0;
    let peak = 0;
    const job = (key: string) =>
      lock.run(key, async () => {
        running++;
        peak = Math.max(peak, running);
        await tick(10);
        running--;
      });
    await Promise.all([job("a"), job("b"), job("c")]);
    expect(peak).toBe(3);
  });

  test("a failure is returned to its caller and doesn't block the next one", async () => {
    const lock = new KeyedLock();
    const failed = lock.run("k", async () => {
      throw new Error("boom");
    });
    const next = lock.run("k", () => "ok");
    await expect(failed).rejects.toThrow("boom");
    expect(await next).toBe("ok");
  });

  test("forgets keys once their work is done", async () => {
    const lock = new KeyedLock();
    await Promise.all([lock.run("a", () => tick()), lock.run("b", () => tick())]);
    await tick(1);
    expect(lock.size).toBe(0);
  });
});
