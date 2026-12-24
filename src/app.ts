import type { IncomingMessage, ServerResponse } from 'node:http'
import { Limiter } from './limits.ts'
import { serverIdOf, Signer } from './tokens.ts'

/** Answers who proved to Mojang that they play as `name`, or null. Throws when Mojang can't be asked. */
export type HasJoined = (name: string, serverId: string) => Promise<{ id: string; name: string } | null>

export interface AppOptions {
  secret: Buffer
  hasJoined: HasJoined
  now?: () => number
}

const MAX_BODY = 32 * 1024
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

const idOf = (value: unknown): string | null => {
  const plain = typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : ''
  return /^[0-9a-f]{32}$/.test(plain) ? plain : null
}

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new Refused(413, 'Too large')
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
 * It never sees a Minecraft token and is never told which server someone plays on. The players
 * someone asks about are answered and dropped, not stored and not logged.
 */
export function createApp({ secret, hasJoined, now = Date.now }: AppOptions) {
  const signer = new Signer(secret, now)
  const online = new Map<string, { until: number; wears?: string }>()
  const strangers = new Limiter(20, 10, now)
  const members = new Limiter(30, 20, now)

  const sweep = () => {
    for (const [id, { until }] of online) if (until <= now()) online.delete(id)
    strangers.sweep()
    members.sweep()
  }

  // Cloudflare in front of Render sets this header itself. Others can be written by anyone.
  const addressOf = (request: IncomingMessage) => String(request.headers['cf-connecting-ip'] ?? request.socket.remoteAddress ?? '')
  const memberOf = (request: IncomingMessage) => {
    const id = signer.open('session', request.headers.authorization?.replace(/^Bearer /, ''))
    if (!id) throw new Refused(401, 'Sign in again')
    if (!members.allow(id)) throw new Refused(429, 'Too many requests')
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
      const { visible, players, wears } = await bodyOf(request)
      if (players !== undefined && (!Array.isArray(players) || players.length > MAX_PLAYERS)) throw new Refused(400, 'Too many players')
      if (wears !== undefined && (typeof wears !== 'string' || !CLOTHES.test(wears))) throw new Refused(400, 'Not a list of cosmetics')
      if (visible === false) online.delete(id)
      else online.set(id, { until: now() + GONE_AFTER, ...(wears !== undefined && { wears }) })
      const asked = new Set((players ?? []).map(idOf))
      const nero = [...asked].filter((p) => p !== null && (online.get(p)?.until ?? 0) > now()) as string[]
      const worn = Object.fromEntries(nero.flatMap((p) => (online.get(p)?.wears ? [[p, online.get(p)!.wears]] : [])))
      return { nero, worn, every: EVERY_SECONDS }
    },

    'DELETE /v1/presence': async (request) => {
      online.delete(memberOf(request))
      return {}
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
