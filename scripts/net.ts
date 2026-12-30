import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { build } from 'rolldown'

/**
 * Writes `net/`: the network that looks at capes, the same one the launcher has, and what runs it, in files that need no packages.
 * Also copies the search for forbidden symbols from the launcher. Run it from the whole repository after either has changed: `node scripts/net.ts`.
 */
const here = import.meta.dirname, root = join(here, '../../..'), net = join(here, '../net'), find = createRequire(import.meta.url)
await mkdir(net, { recursive: true })

const entry = `export * as core from '@tensorflow/tfjs-core'
export { loadGraphModel } from '@tensorflow/tfjs-converter'
export { setWasmPaths, setThreadsCount } from '@tensorflow/tfjs-backend-wasm'`
const { output } = await build({
  input: 'entry',
  platform: 'node',
  write: false,
  plugins: [{ name: 'entry', resolveId: (id: string) => (id === 'entry' ? join(here, 'entry.js') : null), load: (id: string) => (id === join(here, 'entry.js') ? entry : null) }],
  output: { format: 'cjs', minify: true, codeSplitting: false }
})
await writeFile(join(net, 'net.cjs'), output[0].code)
await copyFile(join(dirname(find.resolve('@tensorflow/tfjs-backend-wasm/package.json')), 'wasm-out/tfjs-backend-wasm-simd.wasm'), join(net, 'tfjs-backend-wasm-simd.wasm'))

const models = join(root, 'node_modules/nsfwjs/dist/models/mobilenet_v2_mid')
const [plan, first, second] = await Promise.all(['model.min.js', 'group1-shard1of2.min.js', 'group1-shard2of2.min.js'].map(async (name) => (await import(join(models, name))).default))
await writeFile(join(net, 'model.json'), JSON.stringify({ topology: plan.modelTopology, weights: plan.weightsManifest.flatMap((group: { weights: unknown[] }) => group.weights) }))
await writeFile(join(net, 'model.bin'), Buffer.concat([first, second].map((part: string) => Buffer.from(part, 'base64'))))
await writeFile(join(net, 'LICENSES.txt'), [
  ['nsfwjs (model.json, model.bin)', await readFile(join(root, 'node_modules/nsfwjs/LICENSE'), 'utf8')],
  ['TensorFlow.js (net.cjs, tfjs-backend-wasm-simd.wasm)', 'Copyright Google LLC. Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0']
].map(([name, text]) => `${name}\n${'-'.repeat(name!.length)}\n${text!.trim()}\n`).join('\n'))
await writeFile(join(here, '../src/guard.ts'), await readFile(join(root, 'apps/launcher/src/shared/guard.ts'), 'utf8'))
