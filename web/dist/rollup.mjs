import {runtime} from './runtime.mjs'

let run
async function start() {
  const response = await fetch(new URL('./mini.wasm', import.meta.url))
  if (!response.ok) throw new Error('The rollup module could not load.')
  return runtime(await WebAssembly.compile(await response.arrayBuffer()))
}

self.onmessage = async ({data}) => {
  try {
    run ??= await start()
    self.postMessage({id: data.id, value: run(data.command)})
  } catch (error) {
    self.postMessage({id: data.id, error: error.message})
  }
}
