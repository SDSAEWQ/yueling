// 重录 docs/demo.gif：真渲染、真交互，拿 CDP 的 screencast 帧拼成 GIF。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'

const ROOT = process.cwd()
const OUT = path.join(ROOT, '_shots', 'demo')
const PORT = 9339
const VIEW = { width: 700, height: 620 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

function freePort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => srv.close(() => resolve(true)))
    srv.listen(port, '127.0.0.1')
  })
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.handlers = []
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(JSON.stringify(msg.error)))
        else resolve(msg.result)
      } else if (msg.method) {
        for (const fn of this.handlers) fn(msg.method, msg.params)
      }
    }
  }

  on(fn) { this.handlers.push(fn) }

  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  eval(expression) {
    return this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      .then((r) => (r.exceptionDetails ? Promise.reject(new Error(r.exceptionDetails.text)) : r.result && r.result.value))
  }

  key(key) {
    return this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key })
      .then(() => this.send('Input.dispatchKeyEvent', { type: 'keyUp', key }))
  }

  mouse(type, x, y, extra = {}) {
    return this.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }, extra))
  }
}

async function main() {
  if (!(await freePort(PORT))) throw new Error('端口 ' + PORT + ' 被占了')
  fs.mkdirSync(OUT, { recursive: true })
  for (const f of fs.readdirSync(OUT)) fs.rmSync(path.join(OUT, f), { recursive: true, force: true })
  const profile = path.join(ROOT, '_shots', 'tmp-chrome-demo')
  fs.rmSync(profile, { recursive: true, force: true })

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
    '--window-size=' + VIEW.width + ',' + VIEW.height,
    'http://127.0.0.1:8791/?date=2026-12-10',
  ], { stdio: 'ignore' })

  let cdp = null
  for (let i = 0; i < 60 && !cdp; i++) {
    await sleep(250)
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json()
      const page = list.find((t) => t.type === 'page')
      if (!page) continue
      const ws = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
      cdp = new Cdp(ws)
    } catch (error) { /* retry */ }
  }
  if (!cdp) throw new Error('连不上 Chrome')

  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: VIEW.width, height: VIEW.height, deviceScaleFactor: 2, mobile: false })
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  for (let i = 0; i < 80; i++) {
    const ready = await cdp.eval('!!document.querySelector(\'[data-jieqi-dot]\') && !!window.__jieqiReady')
    if (ready === true) break
    await sleep(120)
  }
  await sleep(700)

  const frames = []
  cdp.on((method, params) => {
    if (method !== 'Page.screencastFrame') return
    frames.push(params.data)
    cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
  })
  const started = Date.now()
  await cdp.send('Page.startScreencast', { format: 'png', maxWidth: VIEW.width * 2, maxHeight: VIEW.height * 2, everyNthFrame: 1 })

  // 1) 圆点安静地待着
  const dot = await cdp.eval('(() => { const d = document.querySelector(\'[data-jieqi-dot]\'); const r = d.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()')
  await sleep(420)

  // 2) 悬停：圆点鼓成卡片（顺手量出裁切框，卡片是开着的）
  await cdp.mouse('mouseMoved', dot.x, dot.y)
  await sleep(950)

  const box = await cdp.eval("(() => { const card = document.querySelector('#dshjieqi-card-dialog'); const d = document.querySelector('[data-jieqi-dot]').getBoundingClientRect(); const r = card ? card.getBoundingClientRect() : null; const left = Math.min(r ? r.left : d.left, d.left) - 14; const right = Math.max(r ? r.right : d.right, d.right) + 14; const top = Math.min(r ? r.top : d.top, d.top) - 12; const bottom = Math.max(r ? r.bottom : d.bottom, d.bottom) + 14; return { left: Math.round(left), top: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) } })()")
  console.log('crop (CSS)', box)

  // 3) 翻到三候页看一眼
  await cdp.key('2')
  await sleep(1050)

  // 4) 回到今天
  await cdp.key('1')
  await sleep(760)

  // 5) 移开鼠标，卡片开始收起——趁那行贴着标题栏的字还没回来就停录
  await cdp.mouse('mouseMoved', 40, 560)
  await sleep(150)

  await cdp.send('Page.stopScreencast')
  console.log('frames', frames.length, 'in', Math.round((Date.now() - started) / 100) / 10 + 's')
  const dir = path.join(OUT, 'frames')
  fs.mkdirSync(dir, { recursive: true })
  let dims = null
  frames.forEach((data, i) => {
    const buf = Buffer.from(data, 'base64')
    fs.writeFileSync(path.join(dir, String(i).padStart(3, '0') + '.png'), buf)
    if (i === 0) dims = { size: buf.length, width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  })
  console.log('frame size', dims)
  fs.writeFileSync(path.join(OUT, 'crop.json'), JSON.stringify(box, null, 2))

  chrome.kill()
}

main().catch((error) => {
  console.error('demo 失败:', error.message)
  process.exit(1)
})
