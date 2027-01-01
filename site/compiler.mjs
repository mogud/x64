// WebAssembly loader for Lin's compiler, media decoder and RV32. Each job gets
// a fresh heap. No file-system, network or host function imports.
let backend, codec, board
async function load(name, meta) {
  const response = await fetch(new URL(name + '.bin.gz', import.meta.url), { cache: 'no-cache' })
  if (!response.ok) throw new Error(name + ' · HTTP ' + response.status)
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'))
  const binary = await new Response(stream).arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', binary))
  if (binary.byteLength !== meta.bytes || Array.from(digest, c => c.toString(16).padStart(2, '0')).join('') !== meta.sha256) {
    throw new Error('Service image mismatch')
  }
  return new Uint8Array(binary)
}
async function prepare(assets) {
  const [module, runtime] = await Promise.all([
    load('cross', assets.cross).then(data => WebAssembly.compile(data)),
    load('native', assets.native)
  ])
  return { module, runtime }
}
onmessage = async ({ data: { service, assets, source } }) => {
  try {
    if (service === 2) board ??= load('board', assets.board).then(data => WebAssembly.compile(data))
    else if (service === 1) codec ??= load('codec', assets.codec).then(data => WebAssembly.compile(data))
    else backend ??= prepare(assets)
    const { module, runtime } = service ? { module: await (service === 2 ? board : codec) } : await backend
    const tool = new WebAssembly.Instance(module, {}).exports
    const input = data => {
      const n = BigInt(data.byteLength), ptr = tool.input(n)
      if (!ptr) throw new Error('Invalid service input size')
      new Uint8Array(tool.memory.buffer, Number(ptr), Number(n)).set(data)
      return [ptr, n]
    }
    const args = input(new Uint8Array(source))
    const code = Number(runtime ? tool.compile(...args, ...input(runtime)) :
      service === 2 ? tool.step(...args) : tool.decode(...args))
    const ptr = Number(tool.result()), length = Number(tool.size())
    if (ptr < 0 || length < 0 || ptr + length > tool.memory.buffer.byteLength) {
      throw new Error('Invalid service response')
    }
    const payload = tool.memory.buffer.slice(ptr, ptr + length)
    postMessage({ code, payload }, [payload])
  } catch (error) {
    backend = codec = board = null
    postMessage({ error: String(error) })
  }
}
