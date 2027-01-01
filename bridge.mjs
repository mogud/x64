// DOM bindings. The panel module owns keyboard translation, focus and
// machine controls. Workers carry no references to the DOM.
const $ = id => document.getElementById(id)
const canvas = $('screen')
// This is a CPU framebuffer. Keep the backing surface on the CPU so
// Chromium never migrates a live, multi-megabyte surface mid-drag.
const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
const decoder = new TextDecoder(), encoder = new TextEncoder()
const text = (ptr, size) => decoder.decode(new Uint8Array(panel.memory.buffer, ptr, size))
const send = data => worker?.postMessage(data)
const input = value => encoder.encodeInto(value, new Uint8Array(panel.memory.buffer, Number(panel.input()), 128)).written
const action = name => panel.action(input(name))
const serial = value => {
  const el = $('log')
  el.textContent = (el.textContent + value).slice(-32768)
  el.scrollTop = el.scrollHeight
}
let worker, panel, painted = false, diskWarning = ''

function effect(a, an, b, bn) {
  const op = text(a, an), value = text(b, bn)
  switch (op) {
    case 'state':
      $('machine').dataset.state = value
      $('pause').disabled = !['paused', 'running'].includes(value)
      $('pause').title = value === 'paused' ? '继续' : '暂停'
      $('pause').setAttribute('aria-label', $('pause').title)
      $('progress').hidden = value !== 'booting'
      for (const id of ['execute','terminal','menu','save']) $(id).disabled = value !== 'running'
      break
    case 'caption': $('state').textContent = value; break
    case 'cover':
      $('cover').hidden = !value
      $('message').textContent = value
      break
    case 'notice':
      $('notice').textContent = value || diskWarning
      $('notice').hidden = !(value || diskWarning)
      break
    case 'focus': canvas.focus({ preventScroll: true }); break
    case 'blur': canvas.blur(); break
    case 'restart': start(); break
    case 'worker': send({ type: value }); break
    case 'dialog':
      $(value).showModal()
      $('log').scrollTop = $('log').scrollHeight
      break
    case 'fullscreen':
      if (document.fullscreenElement) document.exitFullscreen()
      else $('machine').requestFullscreen().catch(e => serial(String(e)))
      break
  }
}

const storage = { ready:'已连接', saving:'正在写入', saved:'已保存', temporary:'临时会话，关闭后丢失', failed:'本地保存失败' }
function problem(reason) {
  serial('\n' + reason + '\n')
  if (panel) action('error')
  else $('message').textContent = String(reason)
}
function receive({ data: d }) {
  switch (d.type) {
    case 'draw':
      ctx.putImageData(new ImageData(new Uint8ClampedArray(d.pixels), d.w, d.h), d.x, d.y)
      if (!painted) { painted = true; action('ready') }
      break
    case 'serial': serial(d.text); break
    case 'sample':
      $('rate').textContent = (d.rate / 10).toFixed(1) + ' MIPS'
      $('share').textContent = d.share + '%'
      $('traces').textContent = d.traces.toLocaleString()
      $('frames').textContent = d.frames + ' FPS'
      $('engine').textContent = d.jit ? 'Wasm JIT' : '解释执行'
      break
    case 'boot': $('backend').textContent = d.assist ? 'Wasm 加速 · 支持回退' : 'LinOS 内编译'; break
    case 'storage':
      $('storage').dataset.status = d.state
      $('storage').textContent = storage[d.state]
      if (d.reason) serial(d.reason)
      if (d.state === 'failed' || d.state === 'temporary' || diskWarning) {
        diskWarning = ['failed','temporary'].includes(d.state) ? storage[d.state] : ''
        $('notice').textContent = diskWarning
        $('notice').hidden = !diskWarning
      }
      break
    case 'loading': action(d.name); break
    case 'loaded': action('loaded'); break
    case 'fallback': serial('JIT · ' + d.reason + '\n'); break
    case 'error': problem(d.reason); break
    case 'stop':
      if (d.code === 101) start()
      else if (d.code === 100) action('off')
      else problem('CPU stop ' + d.code + ' · RIP ' + d.ip + ' · ' + d.detail)
      break
    case 'closed': start(); break
  }
}

function start() {
  worker?.terminate()
  worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
  worker.onmessage = receive
  worker.onerror = e => problem(e.message)
  painted = false
  diskWarning = ''
  $('storage').dataset.status = ''
  for (const id of ['rate','share','traces','frames','storage','backend']) $(id).textContent = '—'
  $('engine').textContent = 'Wasm'
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  $('log').textContent = ''
  action('reset')
  const params = new URLSearchParams(location.search)
  const assist = params.get('assist') !== '0' && params.get('compiler') !== 'guest'
  send({ type: 'start', jit: params.get('jit') !== '0', assist })
  if (document.hidden) action('hidden')
}

function listen() {
  for (const el of document.querySelectorAll('button[id], #cover')) {
    el.addEventListener('click', () => {
      if (el.closest('#guide')) $('guide').close()
      action(el.id)
    })
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('close', () => canvas.focus({ preventScroll: true }))
  }
  for (const type of ['keydown', 'keyup']) canvas.addEventListener(type, e => {
    if (e.metaKey || e.isComposing) return
    if (panel.keyboard(input(e.code), type === 'keydown', e.shiftKey)) e.preventDefault()
  })
  canvas.addEventListener('blur', panel.release)
  window.addEventListener('blur', panel.release)
  function pointer(e) {
    if (e.isPrimary === false) return
    e.preventDefault()
    if (e.type === 'pointerdown') {
      canvas.focus({ preventScroll: true })
      canvas.setPointerCapture(e.pointerId)
    }
    const box = canvas.getBoundingClientRect()
    const fixed = v => Math.round(v * 1024)
    panel.move(fixed(e.clientX - box.left), fixed(e.clientY - box.top),
      fixed(box.width), fixed(box.height), e.buttons, Math.sign(e.deltaY || 0))
  }
  for (const type of ['pointermove','pointerdown','pointerup','wheel']) {
    canvas.addEventListener(type, pointer, { passive:false })
  }
  canvas.addEventListener('pointercancel', panel.release)
  canvas.addEventListener('contextmenu', e => e.preventDefault())
  document.addEventListener('fullscreenchange', () => {
    canvas.focus({ preventScroll:true })
    send({ type: 'refresh' })
  })
  document.addEventListener('visibilitychange', () => action(document.hidden ? 'hidden' : 'visible'))
  window.addEventListener('pagehide', () => send({ type: 'sync' }))
}

try {
  const file = await fetch(new URL('./panel.wasm', import.meta.url))
  const env = {
    effect, key: code => send({ type:'key', code }),
    pointer: (...args) => send({ type:'pointer', args })
  }
  panel = (await WebAssembly.instantiate(await file.arrayBuffer(), { env })).instance.exports
  listen()
  start()
} catch (error) { problem(error) }
