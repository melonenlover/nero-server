import { crc32, deflateSync, inflateSync } from 'node:zlib'

/** Reads and writes the one kind of PNG that capes travel in: eight bits each for red, green, blue and alpha. */
export interface Picture {
  width: number
  height: number
  data: Uint8Array
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** Null for anything else, also when the file claims a size that `sizes` does not allow. Nothing is unpacked before that. */
export function readPng(file: Uint8Array, sizes: (width: number, height: number) => boolean): Picture | null {
  const png = Buffer.from(file.buffer, file.byteOffset, file.length)
  if (png.length < 45 || !png.subarray(0, 8).equals(SIGNATURE) || png.toString('latin1', 12, 16) !== 'IHDR') return null
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  if (!sizes(width, height) || png[24] !== 8 || png[25] !== 6 || png[28] !== 0) return null
  const parts: Buffer[] = []
  for (let at = 8; at + 12 <= png.length;) {
    const size = png.readUInt32BE(at), end = at + 12 + size
    if (end > png.length) return null
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + size))
    at = end
  }
  const row = width * 4, most = height * (row + 1)
  let raw: Buffer
  try {
    // A small file can hold a gigantic one. It is not unpacked any further than the picture is large.
    raw = inflateSync(Buffer.concat(parts), { maxOutputLength: most })
  } catch {
    return null
  }
  if (raw.length !== most) return null
  const data = new Uint8Array(height * row), nothing = Buffer.alloc(row)
  let empty = true
  for (let y = 0; y < height; y++) {
    const kind = raw[y * (row + 1)]!, from = y * (row + 1) + 1, to = y * row
    if (kind > 4) return null
    // Most of a cape is empty. Below an empty line, a line without any difference is empty, too.
    if (nothing.equals(raw.subarray(from, from + row)) && empty) continue
    empty = false
    for (let x = 0; x < row; x++) {
      const a = x > 3 ? data[to + x - 4]! : 0, b = y ? data[to - row + x]! : 0, c = x > 3 && y ? data[to - row + x - 4]! : 0
      data[to + x] = raw[from + x]! + (kind === 1 ? a : kind === 2 ? b : kind === 3 ? (a + b) >> 1 : kind === 4 ? paeth(a, b, c) : 0)
    }
  }
  return { width, height, data }
}

/** How many bytes of a line are more than nothing. */
const reach = (line: Uint8Array) => {
  let end = line.length
  while (end && !line[end - 1]) end--
  return end
}

const chunk = (name: string, data: Uint8Array) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(name, 4, 'latin1')
  out.set(data, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** Writes pixels and nothing else, so nothing that hid in the first file gets through. */
export function writePng({ width, height, data }: Picture): Buffer {
  const row = width * 4, raw = Buffer.alloc(height * (row + 1)), lines = [1, 2, 4].map(() => Buffer.alloc(row))
  let end = 0
  for (let y = 0; y < height; y++) {
    const at = y * row, cost = [0, 0, 0], above = end
    end = reach(data.subarray(at, at + row))
    for (const line of lines) line.fill(0)
    for (let x = 0; x < Math.min(row, Math.max(end, above) + 4); x++) {
      const v = data[at + x]!, a = x > 3 ? data[at + x - 4]! : 0, b = y ? data[at - row + x]! : 0, c = x > 3 && y ? data[at - row + x - 4]! : 0
      const tries = [v - a, v - b, v - paeth(a, b, c)]
      for (let i = 0; i < 3; i++) { lines[i]![x] = tries[i]!; cost[i]! += Math.abs((tries[i]! << 24) >> 24) }
    }
    const least = cost.indexOf(Math.min(...cost))
    raw[y * (row + 1)] = [1, 2, 4][least]!
    raw.set(lines[least]!, y * (row + 1) + 1)
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([SIGNATURE, chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 7 })), chunk('IEND', new Uint8Array())])
}
