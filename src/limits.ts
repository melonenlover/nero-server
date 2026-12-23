/** Allows a burst, then a steady rate. */
export class Limiter {
  readonly #seen = new Map<string, { left: number; at: number }>()
  readonly #burst: number
  readonly #perMinute: number
  readonly #now: () => number

  constructor(burst: number, perMinute: number, now: () => number) {
    this.#burst = burst
    this.#perMinute = perMinute
    this.#now = now
  }

  allow(key: string): boolean {
    const now = this.#now()
    const known = this.#seen.get(key) ?? { left: this.#burst, at: now }
    const left = Math.min(this.#burst, known.left + ((now - known.at) / 60_000) * this.#perMinute)
    this.#seen.set(key, { left: left >= 1 ? left - 1 : left, at: now })
    return left >= 1
  }

  /** Forgets everyone whose allowance is full again. */
  sweep(): void {
    const full = (this.#burst / this.#perMinute) * 60_000
    for (const [key, { at }] of this.#seen) if (this.#now() - at > full) this.#seen.delete(key)
  }
}
