import { Worker } from 'node:worker_threads'
import type { Seen } from './looker.ts'

/** Without anything to look at for this long, the thread ends and gives its memory back. */
const REST = 5 * 60_000
/** On the small server one look takes a few seconds. */
const PATIENCE = 60_000

/** Hands capes to the thread that looks at them. Throws when nobody can say what they show, and then nobody gets to see them. */
export function openEyes(rest = REST, patience = PATIENCE) {
  let worker: Worker | null = null, number = 0, resting: NodeJS.Timeout | undefined
  const waiting = new Map<number, { done: (seen: Seen) => void; failed: (error: Error) => void }>()

  const close = (why = new Error('Nobody looks any more')) => {
    clearTimeout(resting)
    const old = worker
    worker = null
    for (const { failed } of waiting.values()) failed(why)
    waiting.clear()
    return old?.terminate()
  }
  const open = () => {
    const mine = new Worker(new URL('./looker.ts', import.meta.url))
    mine.on('message', ({ id, seen, error }: { id: number; seen?: Seen; error?: string }) => {
      const one = waiting.get(id)
      waiting.delete(id)
      if (seen) one?.done(seen)
      else one?.failed(new Error(error))
    })
    mine.on('error', (error) => { if (worker === mine) void close(error as Error) })
    mine.unref()
    return mine
  }

  const look = async (file: Uint8Array): Promise<Seen> => {
    clearTimeout(resting)
    worker ??= open()
    const id = ++number
    let timer: NodeJS.Timeout | undefined
    try {
      return await new Promise<Seen>((done, failed) => {
        waiting.set(id, { done, failed })
        timer = setTimeout(() => void close(new Error('Looking took too long')), patience)
        worker!.postMessage({ id, file })
      })
    } finally {
      clearTimeout(timer)
      if (!waiting.size) resting = setTimeout(() => void close(), rest).unref()
    }
  }
  return { look, close, busy: () => waiting.size }
}
