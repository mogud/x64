// Web platform bindings for the Lin worker. No ISA, device, timing or
// pixel-format code here. All offsets are checked by the Lin module.
let vm, regs, manifest, dispatch, imports, database
let accelerator, port, watchdog
let paused = false, busy = true, stopped = false, timer, saving, resave = false
const layers = ['desktop', 'compiler', 'typeface', 'browser']
const decoder = new TextDecoder()
const post = (type, data = {}) => postMessage({ type, ...data })
const bytes = (p, n) => new Uint8Array(vm.memory.buffer, Number(p), n)
const channel = new MessageChannel()
channel.port1.onmessage = pump

function fail(error) {
  stopped = true
  clearTimeout(timer)
  post('error', { reason: error.message || String(error) })
}

async function fetchLocal(name) {
  const res = await fetch(new URL(name, import.meta.url), { cache: 'no-cache' })
  if (!res.ok) throw new Error(name + ' · HTTP ' + res.status)
  return res
}

async function transfer(id) {
  const name = layers[id], meta = manifest.assets[name]
  post('loading', { name, size: meta.download })
  const ptr = vm.media(BigInt(meta.bytes))
  if (!ptr) throw new Error('Invalid media size')
  const block = bytes(ptr, meta.bytes)
  const response = await fetchLocal(name + '.bin.gz')
  const reader = response.body.pipeThrough(new DecompressionStream('gzip')).getReader()
  let n = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    block.set(value, n)
    n += value.length
  }
  if (n !== meta.bytes) throw new Error(name + ' · incomplete image')
  const digest = await crypto.subtle.digest('SHA-256', block)
  const hash = Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('')
  if (hash !== meta.sha256) throw new Error(name + ' · image mismatch')
  const result = id ? vm.supply(BigInt(id), BigInt(n)) : vm.load(BigInt(n))
  if (result) throw new Error(name + ' · load ' + result)
  post('loaded', { name })
}

// One transactional page store per pristine image. Claiming pages does
// not clear subsequent writes that happen during an asynchronous commit.
function openStore() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('x64/' + manifest.disk, 1)
    req.onupgradeneeded = () => req.result.createObjectStore('pages')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
}

function restore(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pages')
    const cursor = tx.objectStore('pages').openCursor()
    const area = bytes(vm.media(4096n), 4096)
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error || new Error('Invalid local disk data'))
    cursor.onsuccess = () => {
      const row = cursor.result
      if (!row) return
      if (!Number.isSafeInteger(row.key) || row.value?.byteLength !== 4096) return tx.abort()
      area.set(new Uint8Array(row.value))
      if (vm.overlay(BigInt(row.key))) return tx.abort()
      row.continue()
    }
  })
}

function persist() {
  if (!database) return Promise.resolve()
  if (saving) { resave = true; return saving }
  const page = vm.claim(0n)
  if (page < 0n) return Promise.resolve()
  post('storage', { state: 'saving' })
  saving = new Promise((resolve, reject) => {
    const tx = database.transaction('pages', 'readwrite')
    const store = tx.objectStore('pages')
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error || new Error('Write aborted'))
    for (let i = page; i >= 0n; i = vm.claim(i + 1n)) {
      store.put(bytes(vm.buffer(1n) + i * 4096n, 4096).slice().buffer, Number(i))
    }
  }).then(() => {
    vm.commit(1n)
    post('storage', { state: 'saved' })
  }, error => {
    vm.commit(0n)
    post('storage', { state: 'failed', reason: String(error) })
  }).finally(() => {
    saving = null
    if (resave) { resave = false; return persist() }
  })
  return saving
}

const env = {
  micros: () => BigInt(Math.round(performance.now() * 1000)),
  link(ptr, n, first) {
    try {
      imports ??= { e: { ...vm, table: new WebAssembly.Table({ element: 'anyfunc', initial: 32769 }) } }
      const compiled = new WebAssembly.Module(bytes(ptr, n))
      const instance = new WebAssembly.Instance(compiled, imports)
      if (first) dispatch = instance.exports.tick
      return 1
    } catch (error) {
      post('fallback', { reason: String(error) })
      return 0
    }
  },
  tick: () => dispatch(),
  render(ptr, x, y, w, h) {
    const pixels = bytes(ptr, w * h * 4).slice().buffer
    postMessage({ type: 'draw', x, y, w, h, pixels }, [pixels])
  },
  write(ptr, len) { post('serial', { text: decoder.decode(bytes(ptr, len), { stream: true }) }) },
  sample(rate, share, traces, frames, jit) { post('sample', { rate, share, traces, frames, jit }) },
  save() { void persist() }
}

function schedule(delay) {
  if (paused || stopped || busy) return
  if (delay) timer = setTimeout(pump, delay)
  else channel.port2.postMessage(null)
}

async function pump() {
  if (paused || stopped || busy) return
  timer = undefined
  try {
    const delay = vm.pump()
    if (delay >= 0) return schedule(delay)
    if (delay === -5) {
      submit()
      return schedule(0)
    }
    vm.suspend()
    if (delay === -1) {
      stopped = true
      await persist()
      post('stop', { code: Number(regs[66]), ip: regs[16].toString(16), detail: regs[78].toString(16) })
      return
    }
    busy = true
    await transfer(-delay - 1)
    busy = false
    schedule(0)
  } catch (error) { fail(error) }
}

function submit() {
  const service = Number(vm.service())
  const indicator = service === 2 ? null : setTimeout(() => post('loading', { name: service ? 'processing' : 'building' }), 400)
  let done = false
  const source = bytes(port, Number(vm.request())).slice().buffer
  const sourceSizeLimit = service === 2 ? source.byteLength : 8388608
  const finish = ({ code, payload, error }) => {
    if (done) return
    done = true
    clearTimeout(watchdog)
    clearTimeout(indicator)
    if (indicator !== null) post('loaded')
    if (error) {
      accelerator?.terminate()
      accelerator = null
      // A failed accelerator never launches a stale executable.
      payload = new TextEncoder().encode('Wasm service · ' + error).buffer
      code = 1
    }
    if (payload.byteLength && payload.byteLength <= sourceSizeLimit) bytes(port, payload.byteLength).set(new Uint8Array(payload))
    vm.reply(BigInt(code), BigInt(payload.byteLength))
  }
  try {
    accelerator ??= new Worker(new URL('./compiler.mjs', import.meta.url), { type:'module' })
    accelerator.onmessage = e => finish(e.data)
    accelerator.onerror = e => { e.preventDefault(); finish({ error: e.message || 'Load failed' }) }
    watchdog = setTimeout(() => finish({ error:'Timed out' }), 60000)
    accelerator.postMessage({ service, source, assets: manifest.assets }, [source])
  } catch (error) { finish({ error: String(error) }) }
}

async function start(useJit, assist) {
  const [raw, meta] = await Promise.all([fetchLocal('x64.wasm'), fetchLocal('image.json')])
  manifest = await meta.json()
  vm = (await WebAssembly.instantiate(await raw.arrayBuffer(), { env })).instance.exports
  vm.memory.grow(1056 * 16 - vm.memory.buffer.byteLength / 65536)
  const at = vm.connect(BigInt(vm.memory.buffer.byteLength), useJit ? 1 : 0)
  if (!at) throw new Error('Memory allocation failed')
  regs = new BigInt64Array(vm.memory.buffer, Number(at), 512)
  await transfer(0)
  if (assist && manifest.assets.cross && manifest.assets.native) port = vm.assist()
  if (port && manifest.assets.board) vm.board()
  const launch = async writable => {
    let db
    try { db = await openStore() } catch { /* Private mode can disallow IndexedDB. */ }
    if (db) await restore(db)
    if (writable) database = db
    post('storage', { state: database ? 'ready' : 'temporary' })
    busy = false
    post('boot', { assist: !!port })
    schedule(0)
  }
  if (navigator.locks) {
    await navigator.locks.request('x64/' + manifest.disk, { ifAvailable: true }, async lock => {
      await launch(!!lock)
      if (lock) await new Promise(() => {}) // released by worker termination
    })
  } else await launch(false)
}

onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') return await start(data.jit, data.assist)
    if (data.type === 'pause' || data.type === 'close') {
      paused = true
      clearTimeout(timer)
      timer = undefined
      if (regs) vm.suspend()
      await persist()
      if (data.type === 'close') post('closed')
      return
    }
    if (data.type === 'resume') {
      if (paused) { paused = false; schedule(0) }
      return
    }
    if (data.type === 'sync') { await persist(); return }
    if (!regs || paused || stopped) return
    if (data.type === 'key') vm.key(BigInt(data.code))
    if (data.type === 'pointer') vm.pointer(...data.args.map(BigInt))
    if (data.type === 'refresh') vm.refresh()
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; schedule(0) }
  } catch (error) { fail(error) }
}
