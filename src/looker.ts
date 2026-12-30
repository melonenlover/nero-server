import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parentPort } from 'node:worker_threads'
import { capeSize, shrunk, sides, tidy, tooMuch } from './cape.ts'
import { forbidden } from './guard.ts'
import { readPng, writePng } from './png.ts'

/**
 * Looks at capes in a thread of its own, so that emotes don't wait for it.
 * The network and what runs it lie in `net/`, written there by `scripts/net.ts`.
 */
const SIZE = 224
const net = fileURLToPath(new URL('../net/', import.meta.url))

const load = async () => {
  const { core, loadGraphModel, setWasmPaths, setThreadsCount } = createRequire(import.meta.url)(`${net}net.cjs`)
  setWasmPaths(net)
  setThreadsCount(1)
  if (!(await core.setBackend('wasm'))) throw new Error('The network can\'t run')
  const plan = JSON.parse(readFileSync(`${net}model.json`, 'utf8')), weights = readFileSync(`${net}model.bin`)
  const model = await loadGraphModel(core.io.fromMemory({ modelTopology: plan.topology, weightSpecs: plan.weights, weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.length) }))
  return async (input: Float32Array): Promise<number[]> => {
    const answer = core.tidy(() => model.predict(core.tensor4d(input, [1, SIZE, SIZE, 3])))
    const shares = Array.from((await answer.data()) as Float32Array)
    answer.dispose()
    return shares
  }
}
const ready = load()

export type Seen = { cape: string; picture: Uint8Array } | { refused: 'file' | 'symbol' | 'picture' }

async function look(file: Uint8Array): Promise<Seen> {
  const read = readPng(file, capeSize)
  if (!read) return { refused: 'file' }
  const cape = tidy(read), [front, back, all] = sides(cape)
  if (forbidden(front) || forbidden(back)) return { refused: 'symbol' }
  const rate = await ready
  for (const side of [front, back, all]) if (tooMuch(await rate(shrunk(side, SIZE)))) return { refused: 'picture' }
  // Named after what is to be seen. The same picture in another file has the same name.
  return { cape: createHash('sha1').update(`${cape.width}:`).update(cape.data).digest('hex'), picture: new Uint8Array(writePng(cape)) }
}

parentPort!.on('message', async ({ id, file }: { id: number; file: Uint8Array }) => {
  try {
    parentPort!.postMessage({ id, seen: await look(file) })
  } catch (error) {
    parentPort!.postMessage({ id, error: String(error) })
  }
})
