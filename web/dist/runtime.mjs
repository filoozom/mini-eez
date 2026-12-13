// Minimal WASI reactor for Rust in a dedicated worker. No host files, sockets or process env.
export function runtime(module) {
  let api
  const decode = new TextDecoder()
  const encode = new TextEncoder()
  const bytes = () => new Uint8Array(api.memory.buffer)
  const memory = () => new DataView(api.memory.buffer)
  const wasi = {
    random_get(ptr, len) {
      for (let i = 0; i < len; i += 65536) {
        crypto.getRandomValues(bytes().subarray(ptr + i, ptr + Math.min(i + 65536, len)))
      }
      return 0
    },
    clock_time_get(id, precision, out) {
      const ms = id === 0 ? Date.now() : performance.now()
      memory().setBigUint64(out, BigInt(Math.floor(ms * 1e6)), true)
      return 0
    },
    environ_sizes_get(count, size) {
      memory().setUint32(count, 0, true)
      memory().setUint32(size, 0, true)
      return 0
    },
    environ_get: () => 0,
    fd_write(fd, iov, count, written) {
      let size = 0
      for (let i = 0; i < count; i++) size += memory().getUint32(iov + i * 8 + 4, true)
      memory().setUint32(written, size, true)
      return 0
    },
    fd_prestat_get: () => 8,
    fd_prestat_dir_name: () => 8,
    fd_close: () => 8,
    path_filestat_get: () => 8,
    poll_oneoff: () => 52,
    proc_exit: () => { throw new Error('The rollup worker stopped. Restart the session.') }
  }

  api = new WebAssembly.Instance(module, {wasi_snapshot_preview1: wasi}).exports
  api._initialize?.()
  return command => {
    const input = encode.encode(JSON.stringify(command))
    const offset = api.prepare(input.length)
    bytes().set(input, offset)
    const length = api.execute()
    const result = api.result()
    const reply = JSON.parse(decode.decode(bytes().subarray(result, result + length)))
    if (reply.error) throw new Error(reply.error)
    return reply
  }
}
