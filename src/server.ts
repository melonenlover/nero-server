import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createApp, type HasJoined } from './app.ts'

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
const badgesOf = async (player: string): Promise<string[]> => {
  const response = await fetch(`${SOCIAL}/badges`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'sb_publishable_ZA7Iq2X2NClUHk03qQtFvg_HOfbElWt' }, body: JSON.stringify({ player }), signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new Error(`The social server answered ${response.status}`)
  const { badges } = (await response.json()) as { badges: unknown }
  return Array.isArray(badges) ? badges.filter((b) => typeof b === 'string') : []
}

// A new secret at every start only means that games sign in again. So there is none to keep or to leak.
const app = createApp({ secret: randomBytes(32), hasJoined, badgesOf })
const server = createServer((request, response) => void app.handle(request, response))
server.requestTimeout = 15_000
server.headersTimeout = 10_000
setInterval(app.sweep, 60_000).unref()

const port = Number(process.env.PORT ?? 8787)
server.listen(port, '0.0.0.0', () => console.log(`NERO server listens on ${port}`))
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => server.close(() => process.exit(0)))
