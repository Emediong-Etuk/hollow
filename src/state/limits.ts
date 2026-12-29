import { createHmac, randomBytes } from "node:crypto";

/**
 * Counts what each visitor did in the last window. Kept in memory only, under a hash salted with a value that is
 * new for every process, so an address is never stored and cannot be worked out later.
 */
export class VisitorLimiter {
  readonly #salt = randomBytes(32);
  readonly #seen = new Map<string, number[]>();
  readonly #max: number;
  readonly #windowMs: number;
  constructor(max: number, windowMs: number) {
    this.#max = max;
    this.#windowMs = windowMs;
  }

  /** Returns 0 if allowed, or how many seconds to wait. */
  take(address: string, now = Date.now()): number {
    const key = createHmac("sha256", this.#salt).update(address).digest("base64");
    for (const [k, times] of this.#seen) if (times.at(-1)! <= now - this.#windowMs) this.#seen.delete(k);
    const recent = (this.#seen.get(key) ?? []).filter((t) => t > now - this.#windowMs);
    if (recent.length >= this.#max) return Math.ceil((recent[0]! + this.#windowMs - now) / 1000);
    this.#seen.set(key, [...recent, now]);
    return 0;
  }
}
