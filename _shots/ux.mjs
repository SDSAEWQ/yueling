/* Eyeballs the four comfort changes: the folded 细节 row, the copy glow,
   the expanded detail, and the one line beside the collapsed dot.
   Usage: node _shots/ux.mjs   (server on 8791 must be running) */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(HERE, 'out')
const PROFILE = path.join(HERE, 'tmp-chrome-ux')
const PAGE = 'http://127.0.0.1:' + (process.env.SHOT_PORT || 8791) + '/?gallery=1' + (process.env.SHOT_CLOCK ? '&clock=' + encodeURIComponent(process.env.SHOT_CLOCK) : '')
const DEBUG = 9337
const CHROME = process.env.SHOT_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (response) => {
      let body = ''
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => {
        try { resolve(JSON.parse(body)) } catch (error) { reject(error) }
      })
    }).on('error', reject)
  })
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')
      let data
      try { data = JSON.parse(text) } catch { return }
      if (!data.id || !this.pending.has(data.id)) return
      const { resolve, reject } = this.pending.get(data.id)
      this.pending.delete(data.id)
      if (data.error) reject(new Error(data.error.message))
      else resolve(data.result)
    })
  }

  send(method, params) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params: params || {} }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'eval failed')
    return result.result.value
  }

  async key(key, code) {
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key, code: code || '', windowsVirtualKeyCode: 0, nativeVirtualKeyCode: 0 })
    }
  }

  async mouse(type, x, y) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }

  async shot(file, clip) {
    const result = await this.send('Page.captureScreenshot', { format: 'png', clip: Object.assign({ scale: 1 }, clip) })
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'))
  }
}

const cardRect = `(() => {
  const node = document.querySelector('#dshjieqi-card-dialog')
  if (!node) return null
  const rect = node.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
})()`

async function main() {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--remote-debugging-port=' + DEBUG,
    '--user-data-dir=' + PROFILE,
    '--window-size=900,1100',
    'about:blank',
  ], { stdio: 'ignore' })

  let page
  for (let step = 0; step < 80; step++) {
    try {
      const list = await getJson('http://127.0.0.1:' + DEBUG + '/json/list')
      page = list.find((item) => item.type === 'page')
      if (page) break
    } catch {}
    await sleep(120)
  }
  if (!page) throw new Error('chrome never opened a debugging page')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })
  const cdp = new Cdp(ws)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1100, deviceScaleFactor: 2, mobile: false })
  await cdp.send('Page.navigate', { url: PAGE })
  for (let step = 0; step < 80; step++) {
    if (await cdp.eval('Boolean(window.__ready)').catch(() => false)) break
    await sleep(150)
  }
  await sleep(500)

  const dot = await cdp.eval(`(() => {
    const node = document.querySelector('[data-jieqi-dot]')
    const rect = node.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await cdp.mouse('mousePressed', dot.x, dot.y)
  await cdp.mouse('mouseReleased', dot.x, dot.y)
  await sleep(700)
  await cdp.key('1', 'Digit1')
  await sleep(500)
  await cdp.eval(`(() => { const node = document.querySelector('[data-jieqi-dot]'); if (node && node.blur) node.blur(); return true })()`)

  const rect = await cdp.eval(cardRect)
  const frame = { x: Math.round(rect.x) - 32, y: Math.round(rect.y) - 26, width: 300, height: Math.round(rect.height) + 46 }
  await cdp.shot(path.join(OUT, 'ux-today.png'), frame)
  console.log('ux-today', Math.round(rect.width) + 'x' + Math.round(rect.height))

  // Click the card body: the rows that landed in the clipboard should glow.
  await cdp.mouse('mousePressed', rect.x + rect.width / 2, rect.y + rect.height / 2)
  await cdp.mouse('mouseReleased', rect.x + rect.width / 2, rect.y + rect.height / 2)
  await sleep(180)
  const glowFrame = Object.assign({}, frame, { height: Math.round(rect.height) + 46 })
  await cdp.shot(path.join(OUT, 'ux-copied.png'), glowFrame)
  console.log('ux-copied')

  // Expand 细节.
  await sleep(1400)
  await cdp.eval(`(() => {
    const button = Array.from(document.querySelectorAll('[data-jieqi-control]'))
      .find((node) => (node.textContent || '').indexOf('细节') === 0)
    if (button) button.click()
    return Boolean(button)
  })()`)
  await sleep(420)
  const grown = await cdp.eval(cardRect)
  await cdp.shot(path.join(OUT, 'ux-detail.png'), {
    x: Math.round(grown.x) - 32, y: Math.round(grown.y) - 26, width: 300, height: Math.round(grown.height) + 46,
  })
  console.log('ux-detail', Math.round(grown.width) + 'x' + Math.round(grown.height))

  // Fold it: the dot should carry one quiet line.
  await cdp.key('Escape', 'Escape')
  await sleep(400)
  await cdp.key('Escape', 'Escape')
  await sleep(700)
  const at = await cdp.eval(`(() => {
    const node = document.querySelector('[data-jieqi-dot]')
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  if (!at) throw new Error('dot went missing')
  await cdp.shot(path.join(OUT, 'ux-dock.png'), {
    x: Math.round(at.x) - 230, y: Math.round(at.y) - 18, width: 300, height: 60,
  })
  console.log('ux-dock at', Math.round(at.x) + ',' + Math.round(at.y))

  // Point at the line itself: it should brighten without popping the card.
  // Leave the root first so a previous Escape (which suppresses hover) is reset.
  await cdp.mouse('mouseMoved', 40, 700)
  await sleep(320)
  const label = await cdp.eval(`(() => {
    const node = document.querySelector('[data-jieqi-dock]')
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, left: rect.left, width: rect.width, height: rect.height }
  })()`)
  if (!label) throw new Error('dock label went missing')
  await cdp.mouse('mouseMoved', Math.round(label.x), Math.round(label.y))
  await sleep(240)
  const afterHover = await cdp.eval(`(() => {
    const node = document.querySelector('[data-jieqi-dock]')
    const card = document.querySelector('#dshjieqi-card-dialog')
    return { open: card ? card.getAttribute('aria-hidden') === 'false' : null, opacity: node ? getComputedStyle(node).opacity : null }
  })()`)
  console.log('hover ->', JSON.stringify(afterHover))
  await cdp.shot(path.join(OUT, 'ux-dock-hover.png'), {
    x: Math.round(at.x) - 230, y: Math.round(at.y) - 18, width: 300, height: 60,
  })
  console.log('ux-dock-hover')

  // Regression guard: dwelling on the dot itself must still open the card.
  await cdp.mouse('mouseMoved', 40, 700)
  await sleep(320)
  await cdp.mouse('mouseMoved', Math.round(at.x), Math.round(at.y))
  await sleep(760)
  const afterDot = await cdp.eval(`(() => {
    const card = document.querySelector('#dshjieqi-card-dialog')
    return card ? card.getAttribute('aria-hidden') === 'false' : null
  })()`)
  console.log('dwell on dot opens ->', afterDot)
  await cdp.mouse('mouseMoved', 40, 700)
  await sleep(760)
  const afterLeave = await cdp.eval(`(() => {
    const card = document.querySelector('#dshjieqi-card-dialog')
    return card ? card.getAttribute('aria-hidden') === 'false' : null
  })()`)
  console.log('leaving closes ->', afterLeave)

  // Clicking the quiet line is the explicit way in.
  await cdp.mouse('mouseMoved', Math.round(label.x), Math.round(label.y))
  await sleep(200)
  await cdp.mouse('mousePressed', Math.round(label.x), Math.round(label.y))
  await sleep(60)
  await cdp.mouse('mouseReleased', Math.round(label.x), Math.round(label.y))
  await sleep(560)
  const afterClick = await cdp.eval(`(() => {
    const card = document.querySelector('#dshjieqi-card-dialog')
    return card ? card.getAttribute('aria-hidden') === 'false' : null
  })()`)
  console.log('click on the line opens ->', afterClick)

  ws.close()
  chrome.kill()
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
