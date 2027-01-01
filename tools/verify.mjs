// Wasm host for differential tests. No browser, npm packages or network.
// All guest behavior and the JIT emitter come from the Lin core.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const program = new WebAssembly.Module(readFileSync('build/x64.wasm'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const MiB = 1024 * 1024
const dist = process.argv[3] ?? 'dist'
const manifest = JSON.parse(readFileSync(dist + '/image.json'))
const parts = ['desktop', 'compiler', 'typeface', 'browser']
const assets = {}
for (const [name, item] of Object.entries(manifest.assets)) {
  const compressed = readFileSync(dist + '/' + name + '.bin.gz')
  const data = gunzipSync(compressed)
  assert.equal(compressed.byteLength, item.download, name)
  assert.equal(data.byteLength, item.bytes, name)
  assert.equal(hash(data), item.sha256, name)
  assets[name] = data
}
console.log('Verified sizes and SHA-256 for all local image assets')

// Verify the optional Studio service independently of browser APIs.
// Use the same length-delimited module format as the guest.
function verifyCompiler() {
  const backend = new WebAssembly.Module(assets.cross)
  assert.deepEqual(WebAssembly.Module.imports(backend), [])
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(assets.codec)), [])
  const word = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(n); return bytes }
  function build(files, expected) {
    const c = new WebAssembly.Instance(backend).exports
    const pieces = [word(0x34365800)]
    for (const [path, body] of Object.entries(files)) {
      const file = Buffer.from(path), src = Buffer.from(body)
      pieces.push(word(file.length), word(src.length), file, src)
    }
    function input(data) {
      const n = BigInt(data.byteLength), p = c.input(n)
      new Uint8Array(c.memory.buffer, Number(p), data.byteLength).set(data)
      return [p, n]
    }
    const status = c.compile(...input(Buffer.concat(pieces)), ...input(assets.native))
    const result = Buffer.from(c.memory.buffer, Number(c.result()), Number(c.size()))
    assert.equal(status, expected, result.subarray(0, 160).toString())
    return result
  }
  const output = build({
    'main.lin': 'import std.strings\nfun Main() { Println(" Hello ".Trim()); Println(Value()) }',
    'math.lin': 'import core.math as m\nfun Value() -> I64 { m.AbsI64(-64) }'
  }, 0n)
  assert.equal(output.subarray(0, 8).toString(), '!<arch>\n')
  assert(output.includes('lin_main'))
  const err = build({ 'main.lin': 'fun Main() { Println(missing) }' }, 1n)
  assert.match(err.toString(), /main\.lin:1:.*SEM015/)
  build({ 'main.lin': 'import other\nfun Main() {}' }, 2n)
  console.log('Verified multi-file compilation, core/std imports, diagnostics and fallback')
}
if (assets.cross) verifyCompiler()

// Each accelerated RV32 time slice must match the original, continuously
// running machine, including the framebuffer, register file and UART.
function verifyBoard(elfPath) {
  const board = new WebAssembly.Module(assets.board)
  assert.deepEqual(WebAssembly.Module.imports(board), [])
  const live = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('build/board-reference.wasm'))).exports
  const firmware = readFileSync(elfPath)
  const n = live.size(), p = live.input(n)
  const bytes = () => Buffer.from(live.memory.buffer, Number(p), Number(n))
  const controls = () => new BigInt64Array(live.memory.buffer, Number(p) + 8 * MiB + 256, 29)
  firmware.copy(bytes())
  assert.equal(live.reference(p, BigInt(firmware.length), 0n, 0n), 0n)
  let serial = '', sent = false
  const budget = 1400000n
  for (let i = 0; i < 48; i++) {
    const key = !sent && controls()[13] ? 50n : 0n
    if (key) sent = true
    assert.equal(live.reference(p, 0n, 0n, key), 0n)
    controls()[1] = budget
    const fresh = new WebAssembly.Instance(board).exports
    const input = fresh.input(n)
    new Uint8Array(fresh.memory.buffer, Number(input), Number(n)).set(bytes())
    assert.equal(fresh.step(input, n), 0n)
    const count = live.reference(p, 0n, budget, 0n)
    assert(count > 0n)
    const output = Buffer.from(fresh.memory.buffer, Number(fresh.result()), Number(fresh.size()))
    assert(output.equals(bytes()), 'Different RV32 machine state at batch ' + i)
    const tx = 8 * MiB + 256 + 4096
    serial += output.subarray(tx, tx + Number(controls()[3])).toString()
    if (controls()[13] >= 2n && serial.includes('source=2 ')) break
  }
  assert.match(serial, /source=1 [\s\S]*source=2 /)
  assert(controls()[13] >= 2n)
  console.log('RV32 snapshots match live RISC-V execution, including keyboard input and display')
}
if (assets.board) verifyBoard(process.argv[2] ?? '../linos/build/desktop/APPS/SCOPE.ELF')

function machine(jit, full) {
  const x = new WebAssembly.Instance(program).exports
  const memory = full ? 512 : 96, disk = full ? 128 : 0
  const pages = (full ? 1056 : 448) * 16
  x.memory.grow(pages - x.memory.buffer.byteLength / 65536)
  const buffer = x.memory.buffer
  assert(x.arena(BigInt(buffer.byteLength)))
  const p = x.init(BigInt(memory), BigInt(disk * MiB))
  assert(p)
  const regs = new BigInt64Array(buffer, Number(p), 512)
  const area = (index, len) => new Uint8Array(buffer, Number(x.buffer(BigInt(index))), len)
  const ram = area(0, memory * MiB)
  const drive = area(1, disk * MiB)
  const snapshots = () => {
    const cpu = regs.slice()
    // Drop dispatch counters, JIT scratch and the last active code page.
    cpu[69] = cpu[114] = 0n
    cpu.fill(0n, 85, 90)
    return [new Uint8Array(cpu.buffer), ram, drive, area(5, 1280 * 800 * 4)].map(hash)
  }
  function supply(id) {
    const bytes = assets[parts[id]]
    const n = BigInt(bytes.length), addr = x.media(n)
    assert(addr)
    new Uint8Array(buffer, Number(addr), bytes.length).set(bytes)
    assert.equal(id ? x.supply(BigInt(id), n) : x.load(n), 0n)
  }
  let step = n => x.run(n)
  if (jit) {
    const imports = { e: { ...x, table: new WebAssembly.Table({ element: 'anyfunc', initial: 32769 }) } }
    const link = n => {
      assert(n > 0n)
      const mod = new WebAssembly.Module(area(10, Number(n)))
      return new WebAssembly.Instance(mod, imports).exports
    }
    const { tick } = link(x.dispatcher())
    step = n => {
      assert.equal(x.prepare(n), 0n)
      while (tick() < 0) {
        const len = x.compile()
        if (len) { link(len); x.install() }
      }
    }
  }
  return { x, regs, ram, drive, snapshots, supply, step, serial: area(4, 65536) }
}

function arithmetic(jit) {
  const { regs, ram, step, snapshots } = machine(jit, false)
  regs[16] = 65536n
  regs[4] = 0x80000n
  regs[1] = 12000n
  // Mix signed division, high multiply, floating point, conditional flags,
  // scalar spills and paired XMM transfers. Exercise short fuel boundaries.
  const loop = Buffer.from([
    '4889c8 486bc0fb bb07000000 4899 48f7fb',
    'f2480f2ac0 f20f11442408 f20f104c2408',
    'f20f58c8 f20f59c8 f20f5cc8 660f2ec8 400f97c7',
    '0f114c2410 0f10542410 f2480f2cd2 4889d0',
    '48f7e3 4831c6 48ffc9'
  ].join('').replaceAll(' ', ''), 'hex')
  ram.set(loop, 65536)
  ram.set([0x75, 256 - loop.length - 2, 0xf4], 65536 + loop.length)
  for (let i = 0; i < 1000 && !regs[73]; i++) step(997n)
  assert.equal(regs[73], 1n)
  assert.equal(regs[1], 0n)
  assert.equal(regs[66], 0n)
  if (jit) assert(regs[86] > 150000n)
  return snapshots()
}

function desktop(jit) {
  const { x, regs, drive, snapshots, supply, step, serial } = machine(jit, true)
  supply(0)
  const start = performance.now()
  let log = '', pos = 0
  for (let i = 0; i < 12000; i++) {
    x.time(BigInt(i) * 1000000n)
    step(100000n)
    while (pos < Number(regs[75])) log += String.fromCharCode(serial[pos++ & 65535])
    assert.equal(regs[66], 0n, log)
    assert.equal(regs[115], 0n, 'Boot requested an optional resource')
    if (log.includes('STUDIO_READY')) break
  }
  assert.match(log, /FS_MOUNT_OK[\s\S]*LINOS_DESKTOP_READY[\s\S]*STUDIO_READY/)
  if (jit) assert(regs[86] > 0n && regs[87] > 0n)
  console.log(jit ? 'JIT' : 'Interpreter', Math.round(performance.now() - start), 'ms,', Number(regs[68]), 'instructions')
  const state = snapshots()
  // Reconstruct every omitted range directly via the real device loader.
  for (let i = 1; i < parts.length; i++) supply(i)
  assert.equal(hash(drive), manifest.disk)
  return state
}

assert.deepEqual(arithmetic(true), arithmetic(false))
console.log('Mixed integer/SSE loop matches the interpreter')
assert.deepEqual(desktop(true), desktop(false))
console.log('Boot matched across CPU, RAM, sparse disk and framebuffer. Full FAT image verified.')
