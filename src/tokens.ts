import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Signs small facts, so the server can check them later without storing anything. */
export class Signer {
  readonly #secret: Buffer
  readonly #now: () => number

  constructor(secret: Buffer, now: () => number) {
    this.#secret = secret
    this.#now = now
  }

  // The purpose is part of the signature: a challenge can never pass as a session.
  #mark = (purpose: string, text: string) => createHmac('sha256', this.#secret).update(`${purpose}\n${text}`).digest()

  sign(purpose: string, value: string, seconds: number): string {
    const text = `${value}.${this.#now() + seconds * 1000}.${randomBytes(12).toString('hex')}`
    return `${text}.${this.#mark(purpose, text).toString('base64url')}`
  }

  /** The signed value, or null when it is forged or too old. */
  open(purpose: string, signed: unknown): string | null {
    if (typeof signed !== 'string' || signed.length > 300) return null
    const cut = signed.lastIndexOf('.')
    const text = signed.slice(0, Math.max(cut, 0))
    const given = Buffer.from(signed.slice(cut + 1), 'base64url')
    const right = this.#mark(purpose, text)
    if (given.length !== right.length || !timingSafeEqual(given, right)) return null
    const [value, until] = text.split('.')
    return Number(until) > this.#now() ? value! : null
  }
}

/**
 * What the game tells Mojang when it proves who is playing. The game hashes the challenge itself,
 * so this server could never pass on a value that some Minecraft server is waiting for.
 */
export const serverIdOf = (challenge: string) => createHash('sha1').update(`nero-presence:${challenge}`).digest('hex')
