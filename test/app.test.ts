import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, test } from 'node:test'
import { createApp } from '../src/app.ts'

const ada = 'a'.repeat(32)
const bob = 'b'.repeat(32)
let base: string
let server: Server
let time: number
let sweep: () => void
let mojang: 'up' | 'down'
/** What Mojang knows: who joined with which value. */
let joined: Map<string, string>
let badges: Record<string, string[]> | null
let asked: number
/** What was reported. Null when nobody can say. */
let verdicts: { hidden: string[]; barred: string[] } | null

beforeEach(async () => {
  time = 1_800_000_000_000
  mojang = 'up'
  joined = new Map()
  badges = {}
  asked = 0
  verdicts = { hidden: [], barred: [] }
  const app = createApp({
    secret: Buffer.alloc(32, 7),
    now: () => time,
    badgesOf: async (id) => {
      asked++
      if (!badges) throw new Error('down')
      return badges[id] ?? []
    },
    look: async (file) => {
      const text = Buffer.from(file).toString()
      if (text === 'broken') throw new Error('nobody looks')
      return text === 'bad' ? { refused: 'picture' } : { cape: fileOf(`seen ${text}`), picture: Buffer.from(`clean ${text}`) }
    },
    ticket: async (value) => value.endsWith('.ok'),
    verdict: async (capes, players) => {
      if (!verdicts) throw new Error('down')
      return { hidden: verdicts.hidden.filter((c) => capes.includes(c)), barred: verdicts.barred.filter((p) => players.includes(p)) }
    },
    hasJoined: async (name, serverId) => {
      if (mojang === 'down') throw new Error('down')
      return joined.get(serverId) === name ? { id: name === 'Ada' ? ada : bob, name } : null
    }
  })
  sweep = app.sweep
  server = createServer((q, r) => void app.handle(q, r))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => new Promise((done) => server.close(done)))

const send = async (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
  const response = await fetch(base + path, { method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), headers: { ...headers, ...(token && { authorization: `Bearer ${token}` }) } })
  return { status: response.status, body: (await response.json()) as Record<string, any> }
}
const challenge = async () => (await send('POST', '/v1/challenge')).body.challenge as string
// Written out on purpose instead of imported: the mod in Java has to calculate the same.
const serverId = (c: string) => createHash('sha1').update(`nero-presence:${c}`).digest('hex')
const signIn = async (name: string) => {
  const c = await challenge()
  joined.set(serverId(c), name)
  return (await send('POST', '/v1/session', { name, challenge: c })).body.token as string
}

test('players of NERO find each other, and only those asked about are named', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  assert.deepEqual((await send('POST', '/v1/presence', { players: [bob] }, a)).body.nero, [])
  // With dashes, the way games write it, and next to nonsense.
  const dashed = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  assert.deepEqual((await send('POST', '/v1/presence', { players: [dashed, 'c'.repeat(32), 'nonsense', 5] }, b)).body.nero, [ada])
  assert.deepEqual((await send('POST', '/v1/presence', {}, a)).body.nero, [])
})

test('shows which cosmetics others wear', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  const wears = '8f7aff:cape-night,hat-santa'
  await send('POST', '/v1/presence', { wears }, a)
  const seen = async () => (await send('POST', '/v1/presence', { players: [ada] }, b)).body.worn
  assert.deepEqual(await seen(), { [ada]: wears })
  // Taking everything off, and hiding, both work with the next report.
  await send('POST', '/v1/presence', {}, a)
  assert.deepEqual(await seen(), {})
  for (const bad of ['hello', '8f7aff:', '8f7aff:<b>', 5, `8f7aff:${'a,'.repeat(9)}a`]) assert.equal((await send('POST', '/v1/presence', { wears: bad }, a)).status, 400)
})

test('an emote arrives at once, and only at those who asked for this player', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  let done = false
  const waiting = send('POST', '/v1/emotes', { players: [ada] }, b).finally(() => (done = true))
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(done, false)
  await send('POST', '/v1/emote', { emote: 'emote-wave' }, b)
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(done, false)
  await send('POST', '/v1/emote', { emote: 'emote-clap' }, a)
  const { after, emotes } = (await waiting).body
  assert.deepEqual(emotes, { [ada]: 'emote-clap' })
  // What happened between two questions is not lost, and nothing arrives twice.
  await send('POST', '/v1/emote', { emote: null }, a)
  const next = (await send('POST', '/v1/emotes', { players: [ada], after }, b)).body
  assert.deepEqual(next.emotes, { [ada]: null })
  assert.ok(next.after > after)
  for (const bad of ['dance', 'emote-<b>', 5]) assert.equal((await send('POST', '/v1/emote', { emote: bad }, a)).status, 400)
  time += 61_000
  sweep()
})

/** A movement in which everyone stands still, or with one number changed. */
const film = (frames = 20, change?: (numbers: Int16Array) => void) => {
  const numbers = new Int16Array(frames * 42)
  for (let i = 6; i < numbers.length; i += 7) numbers[i] = 32000
  change?.(numbers)
  return { frames, joints: deflateRawSync(Buffer.from(numbers.buffer)).toString('base64') }
}

test('an emote someone made arrives with its movement, and nothing else gets through', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')], own = 'emote-ownabcdefghij'
  const { after } = (await send('POST', '/v1/emotes', { players: [], own: true }, b)).body
  assert.equal((await send('POST', '/v1/emote', { emote: own, film: { ...film(), name: 'free text' } }, a)).status, 200)
  assert.deepEqual((await send('POST', '/v1/emotes', { players: [ada], after, own: true }, b)).body.films, { [ada]: film() })
  // A game that does not know them is not bothered with them.
  assert.equal((await send('POST', '/v1/emotes', { players: [ada], after }, b)).body.films, undefined)
  const wrong = [undefined, 'text', film(801), { ...film(), frames: 19 }, { ...film(), frames: 21 }, { frames: 20, joints: 'AAAA' }, { frames: 20, joints: 'no base64!' }, film(20, (n) => (n[0] = 30000)), film(20, (n) => (n[6] = 0))]
  for (const each of wrong) assert.equal((await send('POST', '/v1/emote', { emote: own, film: each }, a)).status, 400)
  // What is not made by a player never carries a movement.
  await send('POST', '/v1/emote', { emote: 'emote-wave', film: film() }, a)
  assert.equal((await send('POST', '/v1/emotes', { players: [ada], after, own: true }, b)).body.films, undefined)
})

test('waits only as long as the game wants to', async () => {
  const b = await signIn('Bob'), begun = Date.now()
  assert.deepEqual((await send('POST', '/v1/emotes', { players: [ada], wait: 1 }, b)).body.emotes, {})
  assert.ok(Date.now() - begun < 5000)
})

test('leaves the list by hiding, quitting or going silent', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  const seen = async () => (await send('POST', '/v1/presence', { players: [ada] }, b)).body.nero.length === 1
  const report = (body: object) => send('POST', '/v1/presence', body, a)
  await report({})
  assert.equal(await seen(), true)
  await report({ visible: false })
  assert.equal(await seen(), false)
  await report({ visible: true })
  await send('DELETE', '/v1/presence', undefined, a)
  assert.equal(await seen(), false)
  await report({})
  time += 151_000
  assert.equal(await seen(), false)
  sweep()
})

test('nobody can pretend to be someone else', async () => {
  const c = await challenge()
  joined.set(serverId(c), 'Bob')
  assert.equal((await send('POST', '/v1/session', { name: 'Ada', challenge: c })).status, 403)
  // The raw challenge must not count, or this server could collect sign-ins for other servers.
  const raw = await challenge()
  joined.set(raw, 'Ada')
  assert.equal((await send('POST', '/v1/session', { name: 'Ada', challenge: raw })).status, 403)
  const old = await challenge()
  joined.set(serverId(old), 'Ada')
  time += 61_000
  assert.equal((await send('POST', '/v1/session', { name: 'Ada', challenge: old })).status, 400)
  assert.equal((await send('POST', '/v1/session', { name: 'Ada', challenge: 'made-up' })).status, 400)
  assert.equal((await send('POST', '/v1/session', { name: '../x', challenge: await challenge() })).status, 400)
})

test('forged, foreign and old sessions are refused', async () => {
  const token = await signIn('Ada')
  const forged = token.replace(ada, bob)
  for (const bad of [undefined, 'x', forged, await challenge(), `${token}x`]) assert.equal((await send('POST', '/v1/presence', {}, bad)).status, 401)
  time += 12 * 3600_000 + 1
  assert.equal((await send('POST', '/v1/presence', {}, token)).status, 401)
})

test('says so when Mojang is away', async () => {
  mojang = 'down'
  assert.equal((await send('POST', '/v1/session', { name: 'Ada', challenge: await challenge() })).status, 502)
})

test('survives nonsense and floods', async () => {
  const token = await signIn('Ada')
  for (const body of ['{', '[]', 'null', '"x"']) assert.equal((await send('POST', '/v1/presence', body, token)).status, 400)
  assert.equal((await send('POST', '/v1/presence', { players: Array(301).fill(ada) }, token)).status, 400)
  assert.equal((await send('POST', '/v1/presence', { players: 'x'.repeat(40_000) }, token)).status, 413)
  assert.equal((await send('GET', '/v1/other')).status, 404)
  assert.equal((await send('GET', '/health')).status, 200)
  const flood = await Promise.all(Array.from({ length: 40 }, () => send('POST', '/v1/challenge')))
  assert.ok(flood.some((r) => r.status === 429))
  // Someone else is not punished for it, and a made-up header doesn't help the flooder.
  assert.equal((await send('POST', '/v1/challenge', undefined, undefined, { 'cf-connecting-ip': '1.2.3.4' })).status, 200)
  assert.equal((await send('POST', '/v1/challenge', undefined, undefined, { 'x-forwarded-for': '5.6.7.8' })).status, 429)
  time += 120_000
  assert.equal((await send('POST', '/v1/challenge')).status, 200)
})

test('pieces for a few players are only seen on those who have them', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  const seen = async () => ((await send('POST', '/v1/presence', { players: [ada] }, b)).body.worn as Record<string, string>)[ada]
  const wear = (wears: string) => send('POST', '/v1/presence', { wears }, a)
  await wear('8f7aff:cape-og,hat-crown,shield-dev')
  assert.equal(await seen(), '8f7aff:hat-crown')
  // With nothing left there is nothing to see, but Ada is still there.
  await wear('8f7aff:cape-DEV')
  assert.equal(await seen(), undefined)
  // The answer is kept for a while, and then asked for again.
  assert.equal(asked, 1)
  badges = { [ada]: ['og'] }
  time += 121_000
  await wear('8f7aff:cape-og,hat-crown,shield-dev')
  assert.equal(await seen(), '8f7aff:cape-og,hat-crown')
  // When nobody can be asked, nothing is taken from someone who had it.
  badges = null
  time += 7 * 3600_000
  await wear('8f7aff:cape-og')
  assert.equal(await seen(), '8f7aff:cape-og')
  // Others with names that only look alike are for everyone.
  await wear('8f7aff:hat-frog,cape-devil')
  assert.equal(await seen(), '8f7aff:hat-frog,cape-devil')
})

const png = (text: string) => Buffer.from(text).toString('base64')
const fileOf = (text: string) => createHash('sha1').update(text).digest('hex')
const bring = async (text: string, token: string) => {
  const told = async () => (await send('POST', '/v1/presence', { cape: fileOf(text) }, token)).body.cape
  const first = await told()
  if (first === 'send') await send('POST', '/v1/cape', { picture: png(text) }, token)
  return [first, await told()]
}

test('a cape someone brought is looked at first, and then others see it', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  assert.deepEqual(await bring('good', a), ['send', 'shown'])
  const seen = async () => (await send('POST', '/v1/presence', { players: [ada] }, b)).body.capes?.[ada]
  assert.equal(await seen(), fileOf('seen good'))
  assert.equal(Buffer.from((await send('POST', '/v1/cape/see', { player: ada, cape: await seen() })).body.picture, 'base64').toString(), 'clean good')
  // Knowing only the player, or only the cape, is not enough.
  assert.equal((await send('POST', '/v1/cape/see', { player: bob, cape: await seen() })).status, 404)
  assert.equal((await send('POST', '/v1/cape/see', { player: ada, cape: 'f'.repeat(40) })).status, 404)
  // It goes when the player takes it off, or hides.
  await send('POST', '/v1/presence', {}, a)
  assert.equal(await seen(), undefined)
  assert.deepEqual(await bring('good', a), ['shown', 'shown'])
  await send('POST', '/v1/presence', { cape: fileOf('good'), visible: false }, a)
  assert.equal(await seen(), undefined)
})

test('nobody sees a cape that shows something bad, or that nobody could look at', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  assert.deepEqual(await bring('bad', a), ['send', 'refused'])
  const seen = async () => (await send('POST', '/v1/presence', { players: [ada] }, b)).body.capes
  assert.equal(await seen(), undefined)
  assert.equal((await send('POST', '/v1/cape', { picture: png('broken') }, a)).status, 503)
  assert.deepEqual(await bring('broken', a), ['send', 'send'])
  verdicts = null
  assert.deepEqual(await bring('good', a), ['send', 'send'])
  assert.equal(await seen(), undefined)
  for (const picture of [undefined, 5, '', 'A'.repeat(540 * 1024)]) assert.equal((await send('POST', '/v1/cape', { picture }, b)).status, 400)
  assert.equal((await send('POST', '/v1/cape', { picture: png('good') })).status, 401)
  assert.equal((await send('POST', '/v1/presence', { cape: 'hello' }, a)).status, 400)
})

test('a reported cape disappears for everyone, and comes back when it was fine', async () => {
  const [a, b] = [await signIn('Ada'), await signIn('Bob')]
  await bring('good', a)
  const seen = async () => (await send('POST', '/v1/presence', { players: [ada] }, b)).body.capes?.[ada]
  const own = async () => (await send('POST', '/v1/presence', { cape: fileOf('good') }, a)).body.cape
  const later = async () => { time += 121_000; await own(); sweep(); await new Promise((r) => setTimeout(r, 20)) }
  verdicts = { hidden: [fileOf('seen good')], barred: [] }
  await later()
  assert.equal(await own(), 'hidden')
  assert.equal(await seen(), undefined)
  assert.equal((await send('POST', '/v1/cape/see', { player: ada, cape: fileOf('seen good') })).status, 404)
  // Nobody can say anything: then it stays as it was.
  verdicts = null
  await later()
  assert.equal(await own(), 'hidden')
  verdicts = { hidden: [], barred: [] }
  await later()
  assert.equal(await seen(), fileOf('seen good'))
  verdicts = { hidden: [], barred: [ada] }
  await later()
  assert.equal(await own(), 'barred')
  assert.equal(await seen(), undefined)
})

test('capes leave the memory when nobody wears them, and nobody can bring them without end', async () => {
  const a = await signIn('Ada')
  await bring('good', a)
  await send('POST', '/v1/presence', {}, a)
  time += 11 * 60_000
  sweep()
  assert.equal((await send('POST', '/v1/presence', { cape: fileOf('good') }, a)).body.cape, 'send')
  const answers = []
  for (let i = 0; i < 20; i++) answers.push((await send('POST', '/v1/cape', { picture: png(`good ${i}`) }, a)).status)
  assert.ok(answers.filter((s) => s === 429).length >= 8, answers.join())
})

test('capes for the gallery are only looked at when the other server asks for it', async () => {
  const picture = png('good'), ticket = (sum = createHash('sha256').update(picture).digest('hex')) => `9999999999999.${sum}.ok`
  const look = (body: object) => send('POST', '/v1/cape/look', { picture, name: 'Sky', ticket: ticket(), ...body })
  assert.deepEqual((await look({})).body, { cape: fileOf('seen good'), picture: png('clean good') })
  for (const bad of [{ ticket: undefined }, { ticket: 'x' }, { ticket: ticket('0'.repeat(64)) }, { ticket: ticket().replace('ok', 'no') }, { picture: png('other') }, { name: 5 }]) assert.equal((await look(bad)).status, 403)
  const other = png('bad')
  assert.deepEqual((await look({ picture: other, ticket: ticket(createHash('sha256').update(other).digest('hex')) })).body, { refused: 'picture' })
  assert.deepEqual((await look({ name: 'h1tler' })).body, { refused: 'name' })
})
