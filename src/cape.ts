import type { Picture } from './png.ts'

/** Capes are laid out like Minecraft's own, 64 by 32 blocks. One block is at most 16 pixels wide: finer ones look the same in the game. */
export const FINEST = 16
export const capeSize = (width: number, height: number) => width === height * 2 && Number.isInteger(width / 64) && width >= 64 && width <= 64 * FINEST

/** Only the part that is seen stays, and it hides nothing: a place is either there or not. */
export function tidy({ width, height, data }: Picture): Picture {
  const fine = width / 64, out = new Uint8Array(data.length)
  for (let y = 0; y < 17 * fine; y++) for (let x = 0; x < 22 * fine; x++) {
    const at = (y * width + x) * 4
    if (data[at + 3]! < 128) continue
    out.set(data.subarray(at, at + 3), at)
    out[at + 3] = 255
  }
  return { width, height, data: out }
}

const part = ({ width, data }: Picture, left: number, top: number, w: number, h: number): Picture => {
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) out.set(data.subarray(((y + top) * width + left) * 4, ((y + top) * width + left + w) * 4), y * w * 4)
  return { width: w, height: h, data: out }
}

/** The outside, the inside, and everything at once, for a picture that runs over all of it. */
export function sides(cape: Picture): [Picture, Picture, Picture] {
  const f = cape.width / 64
  return [part(cape, f, f, 10 * f, 16 * f), part(cape, 12 * f, f, 10 * f, 16 * f), part(cape, 0, 0, 22 * f, 17 * f)]
}

/** The picture the network wants: `size` by `size`, on white, colours from 0 to 1. */
export function shrunk({ width, height, data }: Picture, size: number): Float32Array {
  const out = new Float32Array(size * size * 3)
  // Several looks for each new pixel when the picture gets smaller, each of them between four old ones.
  const looks = (length: number) => {
    const n = Math.max(1, Math.ceil(length / size)), low = new Int32Array(size * n), high = new Int32Array(size * n), share = new Float32Array(size * n)
    for (let i = 0; i < size * n; i++) {
      const place = ((i + 0.5) / n / size) * length - 0.5, before = Math.floor(place)
      low[i] = Math.max(0, before)
      high[i] = Math.min(length - 1, before + 1)
      share[i] = place - before
    }
    return { n, low, high, share }
  }
  const across = looks(width), down = looks(height), all = across.n * down.n * 255
  for (let j = 0; j < size * down.n; j++) {
    const top = down.low[j]! * width, bottom = down.high[j]! * width, dy = down.share[j]!, line = Math.floor(j / down.n) * size
    for (let i = 0; i < size * across.n; i++) {
      const left = across.low[i]!, right = across.high[i]!, dx = across.share[i]!, to = (line + Math.floor(i / across.n)) * 3
      for (let k = 0; k < 4; k++) {
        const at = ((k < 2 ? top : bottom) + (k & 1 ? right : left)) * 4, share = (k < 2 ? 1 - dy : dy) * (k & 1 ? dx : 1 - dx) / all, there = data[at + 3]! !== 0
        out[to]! += (there ? data[at]! : 255) * share
        out[to + 1]! += (there ? data[at + 1]! : 255) * share
        out[to + 2]! += (there ? data[at + 2]! : 255) * share
      }
    }
  }
  return out
}

/** What the network answers, in this order: drawing, hentai, neutral, porn, sexy. A little stricter than in the launcher, because here strangers look at it. */
export const tooMuch = (shares: number[]) => shares[1]! + shares[3]! > 0.5 || shares[4]! > 0.85
