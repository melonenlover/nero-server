import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createApp, type HasJoined } from './app.ts'
import { openEyes } from './eyes.ts'

const hasJoined: HasJoined = async (name, serverId) => {
  const url = `${process.env.SESSION_SERVER ?? 'https://sessionserver.mojang.com'}/session/minecraft/hasJoined?${new URLSearchParams({ username: name, serverId })}`
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (response.status === 200) return (await response.json()) as { id: string; name: string }
  // Mojang answers 204 when nobody joined with this value.
  if (response.status === 204 || response.status === 403) return null
  throw new Error(`Mojang answered ${response.status}`)
}

/** The other server of NERO knows who was among the first hundred. The key is a public one. */
const SOCIAL = process.env.SOCIAL ?? 'https://fuosrpkbsivibmkculmj.supabase.co/functions/v1/social'
const social = async (action: string, body: object): Promise<Record<string, unknown>> => {
  const response = await fetch(`${SOCIAL}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'sb_publishable_ZA7Iq2X2NClUHk03qQtFvg_HOfbElWt' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new Error(`The social server answered ${response.status}`)
  return (await response.json()) as Record<string, unknown>
}
const names = (list: unknown): string[] => (Array.isArray(list) ? list.filter((one) => typeof one === 'string') : [])
const badgesOf = async (player: string) => names((await social('badges', { player })).badges)
const AT_ONCE = 500
const verdict = async (capes: string[], players: string[]) => {
  const all = { hidden: [] as string[], barred: [] as string[] }
  for (let i = 0; i < Math.max(capes.length, players.length); i += AT_ONCE) {
    const said = await social('capes', { capes: capes.slice(i, i + AT_ONCE), players: players.slice(i, i + AT_ONCE) })
    if (!Array.isArray(said.hidden) || !Array.isArray(said.barred)) throw new Error('The social server knows nothing of capes')
    all.hidden.push(...names(said.hidden))
    all.barred.push(...names(said.barred))
  }
  return all
}

// A new secret at every start only means that games sign in again. So there is none to keep or to leak.
const app = createApp({ secret: randomBytes(32), hasJoined, badgesOf, look: openEyes().look, ticket: async (ticket) => (await social('ticket', { ticket })).ok === true, verdict })
const server = createServer((request, response) => void app.handle(request, response))
server.requestTimeout = 15_000
server.headersTimeout = 10_000
setInterval(app.sweep, 60_000).unref()

const port = Number(process.env.PORT ?? 8787)
server.listen(port, '0.0.0.0', () => console.log(`NERO server listens on ${port}`))
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => server.close(() => process.exit(0)))
