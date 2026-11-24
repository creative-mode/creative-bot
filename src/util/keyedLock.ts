// Serialises async work per key (e.g. "owner/repo#123" or a Discord user id).
// Work for different keys runs concurrently; work for the same key runs in arrival order.

export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(fn);
    // The tail never rejects, so one failure doesn't block the next caller.
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** Number of keys with pending work (for tests and diagnostics). */
  get size(): number {
    return this.tails.size;
  }
}
