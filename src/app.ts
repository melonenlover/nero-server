import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Limiter } from './limits.ts'
import { filmOf, type Film } from './film.ts'
import { badName } from './guard.ts'
import type { Seen } from './looker.ts'
import { serverIdOf, Signer } from './tokens.ts'

/** Answers who proved to Mojang that they play as `name`, or null. Throws when Mojang can't be asked. */
export type HasJoined = (name: string, serverId: string) => Promise<{ id: string; name: string } | null>

export interface AppOptions {
  secret: Buffer
  hasJoined: HasJoined
  /** What a player may wear that others may not, like "og". Throws when nobody can say. */
  badgesOf?: (id: string) => Promise<string[]>
  /** Looks at a cape someone brought along. Throws when nobody can look. Without it, there are no such capes. */
  look?: (file: Uint8Array) => Promise<Seen>
  /** Whether the other server really asked for this picture. */
  ticket?: (ticket: string) => Promise<boolean>
  /** Which of these capes were reported or blocked, and which of these players may not show any. Throws when nobody can say. */
  verdict?: (capes: string[], players: string[]) => Promise<{ hidden: string[]; barred: string[] }>
  now?: () => number
}

const MAX_BODY = 32 * 1024
/** A movement someone made is larger than anything else a game sends. */
const MAX_FILM_BODY = 100 * 1024
const MAX_PLAYERS = 300
/** Players report once a minute. Missing two reports means they are gone. */
const EVERY_SECONDS = 60
const GONE_AFTER = 150_000

class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** An accent colour and the names of cosmetics every NERO brings along. Never a picture, never free text. */
const CLOTHES = /^[0-9a-f]{6}:[a-z0-9-]{1,40}(,[a-z0-9-]{1,40}){0,5}$/i

/** Pieces that only some players have. */
const SPECIAL = /^(?:cape|wings|hat|bandana|shield)-(og|dev|creator)$/
/** Who has them stays so. Who hasn't may get them soon, and after a failure it is asked again soon. */
const BADGES_KNOWN = 6 * 3600_000
const BADGES_MISSING = 120_000
const BADGES_FAILED = 30_000

/** One of the emotes every NERO brings along. */
const EMOTE = /^emote-[a-z]{1,20}$/
/** One that a player made. It comes with its movement, never with its name. */
const OWN_EMOTE = /^emote-own[a-z]{10}$/
/** Films in one answer. Whoever stands among more dancers than that sees the rest a moment later or not at all. */
const MAX_FILMS = 12
/** How long a question for emotes stays open, and how long an answer is worth something. */
const LISTEN = 25_000
const EMOTE_AGE = 60_000

/** The file of a cape, and the same written out in a body. A photo on the finest cape has about 250 KB. */
const MAX_CAPE = 400 * 1024
const MAX_CAPE_BODY = 550 * 1024
/** All capes together. The server has 512 MB for everything. */
const MAX_SHELF = 96 * 1024 * 1024
/** Capes in line to be looked at. */
const MAX_LINE = 12
/** So long a cape waits for someone to wear it again. */
const CAPE_AGE = 10 * 60_000
const VERDICT_AGE = 120_000
const SHA1 = /^[0-9a-f]{40}$/

/**
 * What became of the cape a player brought: nobody knows it yet, it is being looked at, others see it,
 * it shows something it must not, it was reported or blocked, or this player may not show any.
 */
export type CapeState = 'send' | 'looking' | 'shown' | 'refused' | 'hidden' | 'barred'

const idOf = (value: unknown): string | null => {
  const plain = typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : ''
  return /^[0-9a-f]{32}$/.test(plain) ? plain : null
}

async function bodyOf(request: IncomingMessage, most = MAX_BODY): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > most) throw new Refused(413, 'Too large')
    chunks.push(chunk)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {
    // Falls through to the same answer as any other body that is not an object.
  }
  throw new Refused(400, 'Expected a JSON object')
}

/**
 * Knows who is playing with NERO right now, and nothing else. It lives in memory: a restart
 * forgets everyone, and a minute later every game has reported again.
 *
 * It passes on which NERO cosmetics someone wears, so others can see them.
 *
 * Emotes have to arrive at once. So a game asks once, and the answer waits until someone moves.
 *
 * Emotes that players made travel the same way: only how the joints move, checked number by number, kept for a minute.
 *
 * Capes that players brought along are looked at before anyone else gets them, stay in memory while they are worn,
 * and disappear for everyone when enough players reported them.
 *
 * It never sees a Minecraft token and is never told which server someone plays on. The players
 * someone asks about are answered and dropped, not stored and not logged.
 */
export function createApp({ secret, hasJoined, badgesOf, look, ticket, verdict, now = Date.now }: AppOptions) {
  const signer = new Signer(secret, now)
  const online = new Map<string, { until: number; wears?: string; cape?: string }>()
  /** The last emote of each player, or that it ended. Numbered, so a game can ask for what it has not seen. */
  const emotes = new Map<string, { emote: string | null; film?: Film; number: number; at: number }>()
  const badges = new Map<string, { owned: string[]; until: number }>()
  /** The clothes without the pieces this player has no right to. Undefined when nothing is left. */
  const allowed = async (id: string, wears: string): Promise<string | undefined> => {
    const cut = wears.indexOf(':'), pieces = wears.slice(cut + 1).split(','), special = pieces.map((p) => SPECIAL.exec(p.toLowerCase())?.[1])
    if (special.every((s) => s === undefined)) return wears
    let known = badges.get(id)
    if (!known || (known.until <= now() && special.some((s) => s !== undefined))) {
      const old = known?.owned ?? []
      known = await (badgesOf?.(id) ?? Promise.resolve([])).then((owned) => ({ owned, until: now() + (owned.length ? BADGES_KNOWN : BADGES_MISSING) }), () => ({ owned: old, until: now() + BADGES_FAILED }))
      badges.set(id, known)
    }
    const left = pieces.filter((_, i) => special[i] === undefined || known.owned.includes(special[i]))
    return left.length ? `${wears.slice(0, cut)}:${left.join(',')}` : undefined
  }

  /** The last cape of each player: the file they have, and the name others know it by once it was looked at. */
  const brought = new Map<string, { file: string; cape?: string; state: 'looking' | 'seen' | 'refused'; at: number }>()
  const shelf = new Map<string, { picture: Uint8Array; at: number }>()
  let hidden = new Set<string>(), barred = new Set<string>()
  let line = 0
  const bringers = new Limiter(6, 0.5, now)
  const viewers = new Limiter(150, 120, now)

  const stateOf = (id: string, file: string): CapeState => {
    if (barred.has(id)) return 'barred'
    const own = brought.get(id)
    if (!own || own.file !== file || (own.state === 'seen' && !shelf.has(own.cape!))) return 'send'
    if (own.state !== 'seen') return own.state
    return hidden.has(own.cape!) ? 'hidden' : 'shown'
  }
  /** The cape others get to see on this player, or undefined. */
  const shownOn = (id: string) => {
    const player = online.get(id)
    return player?.cape && player.until > now() && stateOf(id, player.cape) === 'shown' ? brought.get(id)!.cape : undefined
  }
  /** Asks again about every cape that is here. When nobody answers, everything stays as it was. */
  const judge = async (capes = [...shelf.keys()], players = [...brought.keys()]) => {
    if (!verdict || (!capes.length && !players.length)) return
    const said = await verdict(capes, players)
    hidden = new Set([...[...hidden].filter((c) => !capes.includes(c)), ...said.hidden])
    barred = new Set([...[...barred].filter((p) => !players.includes(p)), ...said.barred])
  }
  let judged = now()

  const listeners = new Set<{ players: Set<string>; tell: () => void }>()
  // Goes on counting after a restart.
  let number = now()
  const movers = new Limiter(20, 60, now)
  const ears = new Limiter(60, 90, now)
  const strangers = new Limiter(20, 10, now)
  const members = new Limiter(30, 20, now)

  const sweep = () => {
    for (const [id, { until }] of online) if (until <= now()) online.delete(id)
    for (const [id, { at }] of emotes) if (at + EMOTE_AGE <= now()) emotes.delete(id)
    for (const [id, { until }] of badges) if (until <= now()) badges.delete(id)
    for (const limiter of [strangers, members, movers, ears, bringers, viewers]) limiter.sweep()
    for (const id of online.keys()) {
      const cape = shownOn(id)
      if (cape) shelf.get(cape)!.at = now()
    }
    for (const [cape, { at }] of shelf) if (at + CAPE_AGE <= now()) shelf.delete(cape)
    for (const [id, { at, state, cape }] of brought) if (!online.has(id) && state !== 'looking' && at + CAPE_AGE <= now() && !(cape && shelf.has(cape))) brought.delete(id)
    if (judged + VERDICT_AGE <= now()) {
      judged = now()
      void judge().catch(() => {})
    }
  }

  // Cloudflare in front of Render sets this header itself. Others can be written by anyone.
  const addressOf = (request: IncomingMessage) => String(request.headers['cf-connecting-ip'] ?? request.socket.remoteAddress ?? '')
  const memberOf = (request: IncomingMessage, limiter = members) => {
    const id = signer.open('session', request.headers.authorization?.replace(/^Bearer /, ''))
    if (!id) throw new Refused(401, 'Sign in again')
    if (!limiter.allow(id)) throw new Refused(429, 'Too many requests')
    return id
  }
  const stranger = (request: IncomingMessage) => {
    if (!strangers.allow(addressOf(request))) throw new Refused(429, 'Too many requests')
  }

  const routes: Record<string, (request: IncomingMessage) => Promise<unknown>> = {
    'GET /': async () => ({ name: 'NERO server' }),
    'GET /health': async () => ({ ok: true }),

    'POST /v1/challenge': async (request) => {
      stranger(request)
      return { challenge: signer.sign('challenge', 'join', 60) }
    },

    'POST /v1/session': async (request) => {
      stranger(request)
      const { name, challenge } = await bodyOf(request)
      if (typeof name !== 'string' || !/^\w{1,16}$/.test(name)) throw new Refused(400, 'Not a player name')
      if (!signer.open('challenge', challenge)) throw new Refused(400, 'This challenge is too old')
      const player = await hasJoined(name, serverIdOf(challenge as string)).catch(() => {
        throw new Refused(502, 'Mojang could not be asked')
      })
      const id = idOf(player?.id)
      if (!id) throw new Refused(403, 'Mojang did not confirm this player')
      return { token: signer.sign('session', id, 12 * 3600), id }
    },

    'POST /v1/presence': async (request) => {
      const id = memberOf(request)
      const { visible, players, wears, cape } = await bodyOf(request)
      if (players !== undefined && (!Array.isArray(players) || players.length > MAX_PLAYERS)) throw new Refused(400, 'Too many players')
      if (wears !== undefined && (typeof wears !== 'string' || !CLOTHES.test(wears))) throw new Refused(400, 'Not a list of cosmetics')
      if (cape !== undefined && (typeof cape !== 'string' || !SHA1.test(cape))) throw new Refused(400, 'Not a cape')
      const shown = wears === undefined || visible === false ? undefined : await allowed(id, wears)
      if (visible === false) online.delete(id)
      else online.set(id, { until: now() + GONE_AFTER, ...(shown !== undefined && { wears: shown }), ...(look && cape !== undefined && { cape }) })
      const asked = new Set((players ?? []).map(idOf))
      const nero = [...asked].filter((p) => p !== null && (online.get(p)?.until ?? 0) > now()) as string[]
      const worn = Object.fromEntries(nero.flatMap((p) => (online.get(p)?.wears ? [[p, online.get(p)!.wears]] : [])))
      const capes = Object.fromEntries(nero.flatMap((p) => (shownOn(p) ? [[p, shownOn(p)]] : [])))
      // Games from before 0.24 know nothing of capes that others brought along, and leave them out.
      return { nero, worn, every: EVERY_SECONDS, ...(Object.keys(capes).length && { capes }), ...(look && cape !== undefined && visible !== false && { cape: stateOf(id, cape) }) }
    },

    'DELETE /v1/presence': async (request) => {
      online.delete(memberOf(request))
      return {}
    },

    'POST /v1/cape': async (request) => {
      const id = memberOf(request, bringers)
      if (!look) throw new Refused(404, 'Not found')
      const { picture } = await bodyOf(request, MAX_CAPE_BODY)
      const file = typeof picture === 'string' ? Buffer.from(picture, 'base64') : null
      if (!file?.length || file.length > MAX_CAPE) throw new Refused(400, 'Not a cape')
      const name = createHash('sha1').update(file).digest('hex'), known = stateOf(id, name)
      if (known !== 'send') return { cape: known }
      const held = [...shelf.values()].reduce((all, one) => all + one.picture.length, 0)
      if (line >= MAX_LINE || held > MAX_SHELF) throw new Refused(503, 'Too many capes at once')
      const mine = { file: name, state: 'looking' as const, at: now() }
      brought.set(id, mine)
      line++
      try {
        const seen = await look(file)
        if ('cape' in seen) await judge([seen.cape], [id])
        // Meanwhile the player may have put on another one.
        if (brought.get(id) !== mine) return { cape: 'send' }
        if ('refused' in seen) brought.set(id, { file: name, state: 'refused', at: now() })
        else {
          brought.set(id, { file: name, cape: seen.cape, state: 'seen', at: now() })
          shelf.set(seen.cape, { picture: seen.picture, at: now() })
        }
      } catch {
        // Nobody could look at it, or say whether it was reported before. Then nobody gets to see it.
        if (brought.get(id) === mine) brought.delete(id)
        throw new Refused(503, 'The cape could not be checked')
      } finally {
        line--
      }
      return { cape: stateOf(id, name) }
    },

    // For the gallery. The other server sends what someone wants to show there, with a word that it was asked to.
    'POST /v1/cape/look': async (request) => {
      if (!viewers.allow(addressOf(request))) throw new Refused(429, 'Too many requests')
      if (!look || !ticket) throw new Refused(404, 'Not found')
      const body = await bodyOf(request, MAX_CAPE_BODY)
      const [until, sum] = typeof body.ticket === 'string' ? body.ticket.split('.') : []
      if (typeof body.picture !== 'string' || typeof body.name !== 'string' || !until || sum !== createHash('sha256').update(body.picture).digest('hex')) throw new Refused(403, 'Nobody asked for this')
      if (!(await ticket(body.ticket as string).catch(() => false))) throw new Refused(403, 'Nobody asked for this')
      if (line >= MAX_LINE) throw new Refused(503, 'Too many capes at once')
      if (badName(body.name)) return { refused: 'name' }
      line++
      try {
        const seen = await look(Buffer.from(body.picture, 'base64'))
        return 'refused' in seen ? seen : { cape: seen.cape, picture: Buffer.from(seen.picture).toString('base64') }
      } catch {
        throw new Refused(503, 'The cape could not be checked')
      } finally {
        line--
      }
    },

    // Whoever asks has to know who wears which cape, which only those hear who play with them.
    'POST /v1/cape/see': async (request) => {
      if (!viewers.allow(addressOf(request))) throw new Refused(429, 'Too many requests')
      const { player, cape } = await bodyOf(request)
      const id = idOf(player)
      if (!id || typeof cape !== 'string' || shownOn(id) !== cape) throw new Refused(404, 'Nobody wears this cape')
      return { picture: Buffer.from(shelf.get(cape)!.picture).toString('base64') }
    },

    'POST /v1/emote': async (request) => {
      const id = memberOf(request, movers)
      const { emote, film } = await bodyOf(request, MAX_FILM_BODY)
      if (emote !== null && (typeof emote !== 'string' || !EMOTE.test(emote))) throw new Refused(400, 'Not an emote')
      const own = emote !== null && OWN_EMOTE.test(emote), movement = own ? filmOf(film) : null
      if (own && !movement) throw new Refused(400, 'Not a movement')
      emotes.set(id, { emote, ...(movement && { film: movement }), number: ++number, at: now() })
      for (const listener of listeners) if (listener.players.has(id)) listener.tell()
      return {}
    },

    'POST /v1/emotes': async (request) => {
      memberOf(request, ears)
      const { players, after, own, wait } = await bodyOf(request)
      if (!Array.isArray(players) || players.length > MAX_PLAYERS) throw new Refused(400, 'Too many players')
      const asked = new Set(players.map(idOf).filter((p) => p !== null))
      // Whoever asks for the first time only wants to know what happens from now on.
      const seen = typeof after === 'number' && after <= number ? after : number
      const news = () => [...asked].flatMap((p) => (emotes.get(p) && emotes.get(p)!.number > seen ? [[p, emotes.get(p)!] as const] : []))
      if (!news().length && asked.size) {
        let leave = () => {}
        await new Promise<void>((done) => {
          const listener = { players: asked, tell: done }
          const timer = setTimeout(done, typeof wait === 'number' && wait >= 1 ? Math.min(LISTEN, wait * 1000) : LISTEN)
          request.socket.once('close', done)
          listeners.add(listener)
          leave = () => {
            clearTimeout(timer)
            request.socket.off('close', done)
            listeners.delete(listener)
          }
        }).finally(() => leave())
      }
      const found = news()
      // Games from before 0.11 don't ask for them.
      const films = own === true ? found.filter(([, { film }]) => film).slice(0, MAX_FILMS) : []
      return {
        after: Math.max(seen, ...found.map(([, { number: n }]) => n)),
        emotes: Object.fromEntries(found.map(([p, { emote }]) => [p, emote])),
        ...(films.length && { films: Object.fromEntries(films.map(([p, { film }]) => [p, film])) })
      }
    }
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let status = 200
    let answer: unknown
    try {
      const route = routes[`${request.method} ${(request.url ?? '/').split('?')[0]}`]
      if (!route) throw new Refused(404, 'Not found')
      answer = await route(request)
    } catch (error) {
      status = error instanceof Refused ? error.status : 500
      answer = { error: error instanceof Refused ? error.message : 'Something went wrong' }
      if (status === 500 && !request.destroyed) console.error(error)
    }
    if (response.destroyed) return
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(status === 413 && { connection: 'close' }) })
    response.end(JSON.stringify(answer))
  }

  return { handle, sweep }
}
