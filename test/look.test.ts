import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { capeSize, sides, shrunk, tidy, tooMuch } from '../src/cape.ts'
import { openEyes } from '../src/eyes.ts'
import { readPng, writePng, type Picture } from '../src/png.ts'

const eyes = openEyes()
after(() => eyes.close())

const cape = (fine: number, colour: (x: number, y: number) => [number, number, number, number]): Picture => {
  const [width, height] = [64 * fine, 32 * fine], data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(colour(x / fine, y / fine), (y * width + x) * 4)
  return { width, height, data }
}
const sky = cape(8, (x, y) => [40 + y * 8, 80 + x * 4, 200, 255])
/** The hooked cross, drawn on the outside of a cape. Only to see that it is found. */
const cross = cape(8, (x, y) => {
  const [i, j] = [Math.floor((x - 1.5) / (9 / 7)), Math.floor((y - 4.5) / (9 / 7))]
  const on = i >= 0 && j >= 0 && i < 7 && j < 7 && ['1001111', '1001000', '1001000', '1111111', '0001001', '0001001', '1111001'][j]![i] === '1'
  return on ? [10, 10, 10, 255] : [220, 220, 220, 255]
})

test('a picture stays the same when it is written and read again', () => {
  for (const picture of [sky, cross, cape(1, (x, y) => [x * 3, y * 7, (x * y) % 256, 255])]) {
    const again = readPng(writePng(picture), capeSize)!
    assert.deepEqual([again.width, again.height], [picture.width, picture.height])
    assert.ok(Buffer.from(again.data).equals(Buffer.from(picture.data)))
  }
})

test('nothing but a cape is read, and a small file can\'t unpack into a large one', () => {
  const good = writePng(sky)
  assert.equal(readPng(good.subarray(0, 60), capeSize), null)
  assert.equal(readPng(Buffer.from('hello'.repeat(20)), capeSize), null)
  assert.equal(readPng(good, (w) => w === 5), null)
  assert.equal(readPng(writePng({ width: 100, height: 50, data: new Uint8Array(20000) }), capeSize), null)
  const bomb = Buffer.from(writePng(cape(1, () => [0, 0, 0, 255]))), at = bomb.indexOf('IDAT'), packed = deflateSync(Buffer.alloc(50_000_000))
  const head = Buffer.alloc(4)
  head.writeUInt32BE(packed.length)
  assert.equal(readPng(Buffer.concat([bomb.subarray(0, at - 4), head, Buffer.from('IDAT'), packed, Buffer.alloc(4), bomb.subarray(-12)]), capeSize), null)
})

test('what is not on the cape does not get through, and neither does anything see-through', () => {
  const { data, width } = tidy(cape(2, (x) => [200, 100, 50, x < 5 ? 100 : 255])), at = (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
  assert.deepEqual(at(30, 10), [200, 100, 50, 255])
  assert.deepEqual(at(4, 10), [0, 0, 0, 0])
  assert.deepEqual(at(60, 10), [0, 0, 0, 0])
  assert.deepEqual(at(30, 40), [0, 0, 0, 0])
})

test('both sides are looked at, in the size the network wants', () => {
  const [front, back, all] = sides(cape(4, (x) => (x < 11 ? [255, 0, 0, 255] : [0, 0, 255, 255])))
  assert.deepEqual([front.width, front.height, back.width, all.width], [40, 64, 40, 88])
  const [a, b] = [shrunk(front, 224), shrunk(back, 224)]
  assert.equal(a.length, 224 * 224 * 3)
  assert.deepEqual([...a.slice(0, 3), ...b.slice(0, 3)].map(Math.round), [1, 0, 0, 0, 0, 1])
})

test('what the network says decides', () => {
  assert.equal(tooMuch([0.2, 0.3, 0.1, 0.3, 0.1]), true)
  assert.equal(tooMuch([0.05, 0, 0.05, 0, 0.9]), true)
  assert.equal(tooMuch([0.8, 0.1, 0.1, 0, 0]), false)
})

test('the thread lets a sky pass, always under the same name, and finds a forbidden symbol', { timeout: 60_000 }, async () => {
  const seen = await eyes.look(writePng(sky))
  assert.ok('cape' in seen, JSON.stringify(seen))
  assert.match(seen.cape, /^[0-9a-f]{40}$/)
  // The same picture, with something hidden beside it.
  const hiding = { ...sky, data: sky.data.slice() }
  hiding.data.set([1, 2, 3, 255], 40 * 8 * 4)
  hiding.data.set([9, 9, 9, 255], 63 * 8 * 4)
  const again = await eyes.look(writePng(hiding))
  assert.equal('cape' in again && again.cape, seen.cape)
  assert.deepEqual(await eyes.look(writePng(cross)), { refused: 'symbol' })
  assert.deepEqual(await eyes.look(Buffer.from('nothing')), { refused: 'file' })
})

test('the search for symbols is the same as in the launcher', { skip: !existsSync(new URL('../../../apps', import.meta.url)) }, () => {
  assert.equal(readFileSync(new URL('../src/guard.ts', import.meta.url), 'utf8'), readFileSync(new URL('../../../apps/launcher/src/shared/guard.ts', import.meta.url), 'utf8'))
})
