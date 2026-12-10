/* Clicks 「存图」 in the harness and saves the generated PNG, so the share
   image can be eyeballed without a download dialog. Usage:
     node _shots/share.mjs [outfile]   (server on 8791 must be running) */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(HERE, 'out', 'share.png')
const PROFILE = path.join(HERE, 'tmp-chrome-share')
const PAGE = 'http://127.0.0.1:' + (process.env.SHOT_PORT || 8791) + '/?gallery=1' + (process.env.SHOT_CLOCK ? '&clock=' + encodeURIComponent(process.env.SHOT_CLOCK) : '')
const DEBUG = 9335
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

  async key(key) {
    const code = key.toUpperCase()
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', {
        type, key, code: 'Digit' + key, windowsVirtualKeyCode: 48 + Number(key), nativeVirtualKeyCode: 48 + Number(key), text: type === 'keyDown' ? key : undefined,
      })
    }
  }

  async mouse(type, x, y) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}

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
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '' }).catch(() => {})

  for (let step = 0; step < 80; step++) {
    const ready = await cdp.eval('Boolean(window.__ready)').catch(() => false)
    if (ready) break
    await sleep(150)
  }
  await sleep(400)

  const dot = await cdp.eval(`(() => {
    const node = document.querySelector('[data-jieqi-dot]')
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  if (!dot) throw new Error('no dot')
  await cdp.mouse('mousePressed', dot.x, dot.y)
  await cdp.mouse('mouseReleased', dot.x, dot.y)
  await sleep(700)
  await cdp.key('1')
  await sleep(500)
  await cdp.eval(`(() => { const node = document.querySelector('[data-jieqi-dot]'); if (node && node.blur) node.blur(); return true })()`)

  const grabbed = await cdp.eval(`(async () => {
    const button = document.querySelector('[data-jieqi-share]')
    if (!button) return { error: 'no 存图 button' }
    const original = HTMLAnchorElement.prototype.click
    let href = ''
    let name = ''
    HTMLAnchorElement.prototype.click = function () { href = this.href; name = this.download }
    try { button.click() } finally { HTMLAnchorElement.prototype.click = original }
    return { name: name, href: href }
  })()`)

  if (!grabbed || grabbed.error) throw new Error((grabbed && grabbed.error) || 'share click failed')
  if (!grabbed.href.startsWith('data:image/png;base64,')) throw new Error('unexpected href: ' + String(grabbed.href).slice(0, 40))

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, Buffer.from(grabbed.href.split(',')[1], 'base64'))
  console.log('download name:', grabbed.name)
  console.log('written to', OUT, fs.statSync(OUT).size, 'bytes')

  ws.close()
  chrome.kill()
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
