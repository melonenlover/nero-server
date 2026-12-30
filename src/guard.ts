/**
 * Keeps forbidden symbols off everything people make themselves. Everything is worked out on this computer, no picture is sent anywhere.
 *
 * A symbol is found by its shape: the picture is split into its colours, every connected patch of one colour is brought to the
 * same size, and then laid over the shapes nobody should wear, at every angle.
 */

export interface Pixels {
  width: number
  height: number
  /** Red, green, blue and alpha, one byte each. */
  data: Uint8Array | Uint8ClampedArray
}

const GRID = 32
/** How far the grid reaches from the middle of a shape, measured in its average distance from there. */
const REACH = 1.95
type Mask = Uint8Array

/** Whether a point belongs to a shape. */
type Shape = (x: number, y: number) => boolean

/** The hooked cross in a square from -1 to 1, with strokes of the width `w`. */
const hooked = (w: number, mirrored: boolean): Shape => (px, y) => {
  const x = mirrored ? -px : px, h = w / 2
  if (Math.abs(x) > 1 || Math.abs(y) > 1) return false
  if (Math.abs(x) <= h || Math.abs(y) <= h) return true
  return (y <= -1 + w && x >= 0) || (x >= 1 - w && y >= 0) || (y >= 1 - w && x <= 0) || (x <= -1 + w && y <= 0)
}
/** Lines from point to point. */
const strokes = (points: [number, number][], w: number): Shape => (x, y) => {
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!, [bx, by] = points[i]!, [dx, dy] = [bx - ax, by - ay], along = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
    if (Math.hypot(x - ax - along * dx, y - ay - along * dy) <= w / 2) return true
  }
  return false
}
/** Twice the same rune, side by side. */
const twice = (points: [number, number][], w: number, apart: number): Shape => {
  const one = strokes(points, w)
  return (x, y) => one(x + apart / 2, y) || one(x - apart / 2, y)
}

interface Known {
  mask: Mask
  wide: Mask
  count: number
  /** Places between the strokes, a little away from them. They have to be free. */
  gaps: number[]
}

const grown = (mask: Mask): Mask => {
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    if (!mask[y * GRID + x]) continue
    for (let j = Math.max(0, y - 1); j <= Math.min(GRID - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(GRID - 1, x + 1); i++) out[j * GRID + i] = 1
  }
  return out
}
const known = (mask: Mask): Known => {
  const wide = grown(mask), gaps: number[] = []
  let far = 0
  mask.forEach((on, i) => { if (on) far = Math.max(far, Math.hypot((i % GRID) - GRID / 2 + 0.5, Math.floor(i / GRID) - GRID / 2 + 0.5)) })
  wide.forEach((on, i) => { if (!on && Math.hypot((i % GRID) - GRID / 2 + 0.5, Math.floor(i / GRID) - GRID / 2 + 0.5) < far * 0.75) gaps.push(i) })
  return { mask, wide, count: mask.reduce((all, n) => all + n, 0), gaps }
}

/** Brings points to the grid: the middle to the middle, and the same spread along both sides. `is` answers for the original places. */
function settle(points: ArrayLike<number>, is: Shape): Mask | null {
  const n = points.length / 2
  let [mx, my, vx, vy] = [0, 0, 0, 0]
  for (let i = 0; i < n; i++) { mx += points[i * 2]!; my += points[i * 2 + 1]! }
  mx /= n; my /= n
  for (let i = 0; i < n; i++) { vx += (points[i * 2]! - mx) ** 2; vy += (points[i * 2 + 1]! - my) ** 2 }
  const [sx, sy] = [Math.sqrt((vx / n) * 2), Math.sqrt((vy / n) * 2)]
  if (!sx || !sy) return null
  const out = new Uint8Array(GRID * GRID)
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) out[y * GRID + x] = is(mx + ((x + 0.5) / GRID - 0.5) * 2 * REACH * sx, my + ((y + 0.5) / GRID - 0.5) * 2 * REACH * sy) ? 1 : 0
  return out
}

/** A shape as it lies on the grid, turned by an angle. */
function laid(shape: Shape, angle: number): Known {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)], turned: Shape = (x, y) => shape(x * cos + y * sin, y * cos - x * sin), points: number[] = []
  for (let y = -1.6; y <= 1.6; y += 0.02) for (let x = -1.6; x <= 1.6; x += 0.02) if (turned(x, y)) points.push(x, y)
  return known(settle(points, turned)!)
}

let crosses: Known[] | null = null, runes: Known[] | null = null
const allCrosses = () => (crosses ??= [0.44, 0.36, 0.28, 0.2].flatMap((w) => [false, true].flatMap((m) => Array.from({ length: 15 }, (_, i) => laid(hooked(w, m), (i * Math.PI) / 30)))))
const BOLT: [number, number][] = [[0.27, -1], [-0.4, 0.16], [0.4, -0.16], [-0.27, 1]], SIG: [number, number][] = [[-0.3, -1], [-0.3, 0.2], [0.3, -0.2], [0.3, 1]]
const allRunes = () => (runes ??= [0.2, 0.3].flatMap((w) => [0.75, 1].flatMap((apart) => [BOLT, SIG, SIG.map(([x, y]): [number, number] => [-x, y])].flatMap((p) => [-0.14, 0, 0.14].map((a) => laid(twice(p, w, apart), a))))))

/** How well a shape from a picture covers one of the known shapes, from 0 to 1. A cell next to the edge does not count as wrong. */
function alike(a: Known, b: Known): number {
  let [ab, ba, both] = [0, 0, 0]
  for (let i = 0; i < a.mask.length; i++) {
    if (a.mask[i]) { ab += b.wide[i]!; both += b.mask[i]! }
    if (b.mask[i]) ba += a.wide[i]!
  }
  const filled = b.gaps.reduce((all, i) => all + a.mask[i]!, 0)
  return Math.min(ab / a.count, ba / b.count, both / (a.count + b.count - both) + 0.22, 1 - filled / Math.max(1, b.gaps.length))
}
const best = (shape: Known, against: Known[]) => against.reduce((most, k) => Math.max(most, alike(shape, k)), 0)

/** Large pictures get smaller by averaging, small ones larger without. See-through places are a colour of their own. */
function sized({ width, height, data }: Pixels): { w: number; h: number; rgb: Float32Array } {
  const long = Math.max(width, height), up = long < 60 ? Math.ceil(60 / long) : 1, down = Math.max(1, long / 112), w = Math.max(1, Math.round((width * up) / down)), h = Math.max(1, Math.round((height * up) / down))
  const rgb = new Float32Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [x0, y0] = [Math.floor((x * width) / w), Math.floor((y * height) / h)], [x1, y1] = [Math.max(x0 + 1, Math.floor(((x + 1) * width) / w)), Math.max(y0 + 1, Math.floor(((y + 1) * height) / h))]
    let [r, g, b, n] = [0, 0, 0, 0]
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
      const at = (j * width + i) * 4, solid = data[at + 3]! >= 128
      r += solid ? data[at]! : 255; g += solid ? data[at + 1]! : 0; b += solid ? data[at + 2]! : 220; n++
    }
    rgb.set([r / n, g / n, b / n], (y * w + x) * 3)
  }
  return { w, h, rgb }
}

/** The number of the closest of `k` colours for each place. The colours are found in the picture, always the same way. */
function colours(rgb: Float32Array, k: number): Uint8Array {
  const n = rgb.length / 3, middle = [rgb[0]!, rgb[1]!, rgb[2]!], away = new Float32Array(n).fill(Infinity), out = new Uint8Array(n)
  const from = (i: number, c: number) => (rgb[i * 3]! - middle[c * 3]!) ** 2 + (rgb[i * 3 + 1]! - middle[c * 3 + 1]!) ** 2 + (rgb[i * 3 + 2]! - middle[c * 3 + 2]!) ** 2
  for (let c = 1; c < k; c++) {
    let far = 0
    for (let i = 0; i < n; i++) { away[i] = Math.min(away[i]!, from(i, c - 1)); if (away[i]! > away[far]!) far = i }
    if (away[far]! < 200) break
    middle.push(rgb[far * 3]!, rgb[far * 3 + 1]!, rgb[far * 3 + 2]!)
  }
  const many = middle.length / 3
  for (let round = 0; round < 7; round++) {
    const sum = new Float64Array(many * 4)
    for (let i = 0; i < n; i++) {
      let near = 0
      for (let c = 1, least = from(i, 0); c < many; c++) { const d = from(i, c); if (d < least) { least = d; near = c } }
      out[i] = near
      for (let j = 0; j < 3; j++) sum[near * 4 + j]! += rgb[i * 3 + j]!
      sum[near * 4 + 3]!++
    }
    for (let c = 0; c < many; c++) if (sum[c * 4 + 3]) for (let j = 0; j < 3; j++) middle[c * 3 + j] = sum[c * 4 + j]! / sum[c * 4 + 3]!
  }
  return out
}

interface Patch { points: number[]; left: number; top: number; right: number; bottom: number }
/** Connected places, also over corners. */
function patches(is: Uint8Array, w: number, h: number): Patch[] {
  const seen = new Uint8Array(is.length), found: Patch[] = []
  for (let start = 0; start < is.length; start++) {
    if (!is[start] || seen[start]) continue
    const open = [start], patch: Patch = { points: [], left: w, top: h, right: 0, bottom: 0 }
    seen[start] = 1
    while (open.length) {
      const at = open.pop()!, x = at % w, y = (at - x) / w
      patch.points.push(x, y)
      patch.left = Math.min(patch.left, x); patch.right = Math.max(patch.right, x); patch.top = Math.min(patch.top, y); patch.bottom = Math.max(patch.bottom, y)
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
        const next = j * w + i
        if (is[next] && !seen[next]) { seen[next] = 1; open.push(next) }
      }
    }
    found.push(patch)
  }
  return found
}
const wide = (p: Patch) => p.right - p.left + 1, tall = (p: Patch) => p.bottom - p.top + 1
function shapeOf(points: number[], w: number, h: number): Known | null {
  const own = new Uint8Array(w * h)
  for (let i = 0; i < points.length; i += 2) own[points[i + 1]! * w + points[i]!] = 1
  const mask = settle(points, (x, y) => { const [i, j] = [Math.round(x), Math.round(y)]; return i >= 0 && j >= 0 && i < w && j < h && own[j * w + i] === 1 })
  return mask && known(mask)
}

const CROSS = 0.93, RUNES = 0.95

/** How much the picture looks like it holds a hooked cross or the runes of the SS, from 0 to 1 each. Exported for the tests. */
export function looksLike(picture: Pixels): { cross: number; runes: number } {
  const { w, h, rgb } = sized(picture), most = { cross: 0, runes: 0 }
  for (const k of [2, 3, 4, 6, 9]) {
    const color = colours(rgb, k)
    for (let c = 0; c < k; c++) for (const inside of k === 2 ? [true] : [true, false]) {
      const parts = patches(color.map((n) => ((n === c) === inside ? 1 : 0)), w, h).filter((p) => tall(p) >= 9 && wide(p) >= 3 && p.points.length > 24).sort((a, b) => b.points.length - a.points.length).slice(0, 80)
      for (const p of parts) {
        const shape = wide(p) / tall(p), full = p.points.length / 2 / (wide(p) * tall(p))
        if (Math.min(wide(p), tall(p)) < 12 || shape < 0.6 || shape > 1.7 || full < 0.2 || full > 0.8) continue
        const own = shapeOf(p.points, w, h)
        if (own) most.cross = Math.max(most.cross, best(own, allCrosses()))
      }
      const bolts = parts.filter((p) => { const s = wide(p) / tall(p); return s > 0.15 && s < 0.85 })
      for (const a of bolts) for (const b of bolts) {
        const gap = b.left - a.right
        if (a.left >= b.left || Math.abs(tall(a) - tall(b)) > 0.2 * tall(a) || Math.abs(wide(a) - wide(b)) > 0.3 * wide(a) || Math.abs(a.top - b.top) > 0.2 * tall(a) || gap > 0.6 * tall(a) || gap < -0.4 * wide(a)) continue
        const own = shapeOf([...a.points, ...b.points], w, h)
        if (own) most.runes = Math.max(most.runes, best(own, allRunes()))
      }
    }
  }
  return most
}

/** Looks at each square of a small drawing: a hooked cross with straight edges, also when its strokes run into something else. */
export function drawnCross(columns: number, rows: number, grid: string[]): boolean {
  const rgb = grid.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) || 0)), far = (a: number, b: number) => Math.hypot(...rgb[a]!.map((n, i) => n - rgb[b]![i]!))
  for (let s = 1; s <= 5; s++) for (let g = 1; g <= 6; g++) {
    const n = 3 * s + 2 * g, w = (2 * s) / n
    if (n > columns || n > rows || g > s * 4) continue
    for (const mirrored of [false, true]) {
      const is = hooked(w, mirrored), cells = Array.from({ length: n * n }, (_, i) => is((((i % n) + 0.5) / n) * 2 - 1, ((Math.floor(i / n) + 0.5) / n) * 2 - 1))
      for (let top = 0; top + n <= rows; top++) for (let left = 0; left + n <= columns; left++) {
        const middle = (top + (n >> 1)) * columns + left + (n >> 1)
        if (cells.every((on, i) => { const d = far((top + Math.floor(i / n)) * columns + left + (i % n), middle); return on ? d < 45 : d > 60 })) return true
      }
    }
  }
  return false
}

export function forbidden(picture: Pixels): boolean {
  const { cross, runes } = looksLike(picture)
  return cross >= CROSS || runes >= RUNES
}

const WORDS = ['hitler', 'heilhitl', 'siegheil', 'nazi', 'hakenkreuz', 'swastika', 'waffenss', 'whitepower', 'kukluxklan', 'nigger', 'nigga', 'faggot', 'kanake', 'judensau', 'holocaust', 'porn', 'hentai', 'blowjob', 'childporn']
/** Names nobody should give anything. Signs and numbers in place of letters do not hide them. */
export function badName(name: string): boolean {
  const plain = name.toLowerCase().normalize('NFKD').replace(/[0134578@$!|]/g, (c) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'i' })[c]!).replace(/[^a-z]/g, '')
  return WORDS.some((w) => plain.includes(w)) || /(^|\D)(1488|14\/88|88 ?14)(\D|$)/.test(name)
}
