import { inflateRawSync } from 'node:zlib'

/** Where each of six joints is and how it is turned, twenty times a second. */
export interface Film {
  frames: number
  joints: string
}

const JOINTS = 6
const NUMBERS = 7
const MAX_FRAMES = 800
const MAX_LETTERS = 96 * 1024
/** Pixels of the skin, 256 steps each. Nothing leaves the reach of a player by more than two blocks. */
const FAR = 48 * 256

/** The movement, if it is nothing else: the right size, joints near the body and turns that are turns. */
export function filmOf(value: unknown): Film | null {
  if (typeof value !== 'object' || value === null) return null
  const { frames, joints } = value as Record<string, unknown>
  if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 1 || frames > MAX_FRAMES) return null
  if (typeof joints !== 'string' || joints.length > MAX_LETTERS || !/^[A-Za-z0-9+/]+={0,2}$/.test(joints)) return null
  const size = frames * JOINTS * NUMBERS * 2
  let raw: Buffer
  try {
    raw = inflateRawSync(Buffer.from(joints, 'base64'), { maxOutputLength: size })
  } catch {
    return null
  }
  if (raw.length !== size) return null
  for (let at = 0; at < size; at += NUMBERS * 2) {
    let length = 0
    for (let i = 0; i < NUMBERS; i++) {
      const number = raw.readInt16LE(at + i * 2)
      if (i < 3 && Math.abs(number) > FAR) return null
      if (i >= 3) length += (number / 32000) ** 2
    }
    if (Math.abs(length - 1) > 0.01) return null
  }
  return { frames, joints }
}
