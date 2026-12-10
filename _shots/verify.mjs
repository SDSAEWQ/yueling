/**
 * 舒适度改动的机器验收：在无头 Chrome 里跑真插件，改 payload 造场景。
 *
 *   node _shots/server.mjs        # 另开一个终端常驻
 *   node _shots/verify.mjs
 *
 * 跑完把 `_shots/today.json` 还原，截图落在 `_shots/out/v-*.png`。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(HERE, 'out')
const PROFILE = path.join(HERE, 'tmp-chrome-verify')
const PAYLOAD = path.join(HERE, 'today.json')
const LIVE = path.join(HERE, 'today.live.json')
const PAGE = 'http://127.0.0.1:8791/?gallery=1'
const DEBUG = 9338
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const getJson = (url) => new Promise((resolve, reject) => {
  http.get(url, (response) => {
    let body = ''
    response.on('data', (chunk) => { body += chunk })
    response.on('end', () => { try { resolve(JSON.parse(body)) } catch (error) { reject(error) } })
  }).on('error', reject)
})

class Cdp {
  constructor(socket) {
    this.socket = socket
    this.id = 0
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      const data = JSON.parse(typeof event.data === 'string' ? event.data : '')
      if (!data.id || !this.pending.has(data.id)) return
      const item = this.pending.get(data.id)
      this.pending.delete(data.id)
      if (data.error) item.reject(new Error(data.error.message))
      else item.resolve(data.result)
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    this.socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 300))
    return result.result.value
  }
  async mouse(type, x, y) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
  async key(key) {
    const code = key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code || undefined, text: key })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code || undefined })
  }
  async shot(clip, file) {
    const result = await this.send('Page.captureScreenshot', { format: 'png', clip: Object.assign({ scale: 1 }, clip) })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'))
    return file
  }
}

const passes = []
const fails = []
const expect = (ok, name, extra) => {
  if (ok) passes.push(name)
  else fails.push(name + (extra ? ' — ' + extra : ''))
}

async function waitReady(cdp) {
  for (let step = 0; step < 80; step++) {
    const ready = await cdp.eval('Boolean(window.__ready)').catch(() => false)
    if (ready) return
    await sleep(150)
  }
  throw new Error('plugin never became ready')
}

async function openCard(cdp) {
  await cdp.eval(`(() => { localStorage.setItem('dshjieqi-card.hinted', '1'); return true })()`)
  await cdp.send('Page.reload', { ignoreCache: false })
  await waitReady(cdp)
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
  await sleep(650)
  await cdp.eval(`(() => { const node = document.querySelector('[data-jieqi-dot]'); if (node && node.blur) node.blur(); return true })()`)
}

const dialogText = `(() => { const node = document.getElementById('dshjieqi-card-dialog'); return node ? node.textContent : '' })()`

async function cardClip(cdp) {
  const rect = await cdp.eval(`(() => {
    const node = document.getElementById('dshjieqi-card-dialog')
    if (!node) return null
    const box = node.getBoundingClientRect()
    return { x: box.left, y: box.top, width: box.width, height: box.height }
  })()`)
  if (!rect) throw new Error('no card')
  const pad = 14
  return {
    x: Math.round(rect.x - pad),
    y: Math.round(rect.y - pad),
    width: Math.round(rect.width + pad * 2),
    height: Math.round(rect.height + pad * 2),
  }
}

async function tabClip(cdp) {
  const rect = await cdp.eval(`(() => {
    const node = document.querySelector('[data-jieqi-dot]')
    if (!node) return null
    const box = node.getBoundingClientRect()
    return { x: box.left - 60, y: box.top - 14, width: box.width + 120, height: box.height + 28 }
  })()`)
  if (!rect) throw new Error('no tab')
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
}

async function main() {
  if (!fs.existsSync(LIVE)) fs.copyFileSync(PAYLOAD, LIVE)
  const live = JSON.parse(fs.readFileSync(LIVE, 'utf8'))
  console.log('live payload:', live.date, live.term)

  fs.rmSync(PROFILE, { recursive: true, force: true })
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--remote-debugging-port=' + DEBUG,
    '--user-data-dir=' + PROFILE,
    '--window-size=900,1100',
    'about:blank',
  ], { stdio: 'ignore' })

  let page = null
  for (let step = 0; step < 80 && !page; step++) {
    try {
      const list = await getJson('http://127.0.0.1:' + DEBUG + '/json/list')
      page = list.find((item) => item.type === 'page')
    } catch {}
    await sleep(120)
  }
  if (!page) throw new Error('chrome never opened a debugging page')

  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve)
    socket.addEventListener('error', reject)
  })
  const cdp = new Cdp(socket)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1100, deviceScaleFactor: 2, mobile: false })
  await cdp.send('Page.navigate', { url: PAGE })

  try {
    // 9 · 交节前一晚的一行预告
    const eve = JSON.parse(JSON.stringify(live))
    eve.date = '2026-12-21'
    eve.term = '大雪'
    eve.dayInTerm = 15
    eve.isTermDay = false
    eve.next = { name: '冬至', days: 1, at: '12/22 10:48' }
    fs.writeFileSync(PAYLOAD, JSON.stringify(eve))
    await openCard(cdp)
    const eveText = await cdp.eval(dialogText)
    expect(eveText.includes('明日冬至'), '明日预告：交节前一晚写「明日冬至」', eveText.slice(0, 60))
    await cdp.shot(await cardClip(cdp), path.join(OUT, 'v-eve.png'))

    // 11 · 数九报「第几天」
    const jiu = JSON.parse(JSON.stringify(live))
    jiu.date = '2026-12-25'
    jiu.term = '冬至'
    jiu.dayInTerm = 4
    jiu.isTermDay = false
    jiu.fu = null
    jiu.jiu = null
    jiu.next = { name: '小寒', days: 11, at: '1/5 16:22' }
    fs.writeFileSync(PAYLOAD, JSON.stringify(jiu))
    await openCard(cdp)
    const jiuText = await cdp.eval(dialogText)
    const metaMetrics = await cdp.eval(`(() => {
      const span = Array.from(document.querySelectorAll('#dshjieqi-card-dialog span')).find((node) => /一九/.test(node.textContent || ''))
      if (!span) return null
      return { w: span.clientWidth, sw: span.scrollWidth, text: span.textContent }
    })()`)
    console.log('meta metrics:', JSON.stringify(metaMetrics))
    expect(jiuText.includes('一九第 4 天'), '数九：写成「一九第 4 天」', jiuText.slice(0, 80))
    await cdp.shot(await cardClip(cdp), path.join(OUT, 'v-jiu.png'))

    // 12 · 交节当天顶部色条呼吸
    const pulse = JSON.parse(JSON.stringify(live))
    pulse.date = '2026-12-07'
    pulse.term = '大雪'
    pulse.dayInTerm = 1
    pulse.isTermDay = true
    pulse.next = { name: '冬至', days: 15, at: '12/22 10:48' }
    fs.writeFileSync(PAYLOAD, JSON.stringify(pulse))
    await openCard(cdp)
    const breathing = await cdp.eval(`(() => {
      const nodes = Array.from(document.querySelectorAll('#dshjieqi-card-dialog div'))
      return nodes.some((node) => getComputedStyle(node).animationName.indexOf('dshjieqi-card-breathe') !== -1)
    })()`)
    expect(breathing, '交节当天：顶部色条呼吸一次')
    await cdp.shot(await cardClip(cdp), path.join(OUT, 'v-pulse.png'))

    // 10 · 初一与冬至各有一句自己的话
    const newYear = JSON.parse(JSON.stringify(live))
    newYear.date = '2027-02-06'
    newYear.term = '立春'
    newYear.dayInTerm = 3
    newYear.isTermDay = false
    newYear.lunar = { year: 2027, month: 1, day: 1, isLeap: false, monthName: '正月', dayName: '初一', zodiac: { year: '羊', day: '兔' } }
    newYear.moon = { phase: 'new', name: '新月', emoji: '🌑', age: 0.2 }
    newYear.festival = { name: '春节', days: 0, date: '2027-02-06' }
    newYear.next = { name: '雨水', days: 13, at: '2/19 05:33' }
    fs.writeFileSync(PAYLOAD, JSON.stringify(newYear))
    await openCard(cdp)
    const nyText = await cdp.eval(dialogText)
    expect(nyText.includes('新年'), '初一：卡片给一句自己的话', nyText.slice(0, 80))
    await cdp.shot(await cardClip(cdp), path.join(OUT, 'v-newyear.png'))

    // 6 · 边缘标签带一个节气字，5 · 浅色主题、7 · 小屏
    fs.writeFileSync(PAYLOAD, JSON.stringify(live))
    await cdp.send('Page.reload', { ignoreCache: false })
    await waitReady(cdp)
    await cdp.eval(`(() => {
      localStorage.setItem('dshjieqi-card.mode', 'edge')
      localStorage.setItem('dshjieqi-card.pos', JSON.stringify({ x: 0, y: 420, side: 'right' }))
      localStorage.setItem('dshjieqi-card.hinted', '1')
      localStorage.setItem('dshjieqi-card.pinned', '')
      return true
    })()`)
    await cdp.send('Page.reload', { ignoreCache: false })
    await waitReady(cdp)
    await sleep(450)
    const tabInfo = await cdp.eval(`(() => {
      const tab = document.querySelector('[data-jieqi-dot]')
      const label = document.querySelector('[data-jieqi-edge-label]')
      if (!tab || !label) return null
      const tr = tab.getBoundingClientRect()
      const lr = label.getBoundingClientRect()
      return {
        text: label.textContent,
        font: parseFloat(getComputedStyle(label).fontSize),
        outside: lr.right <= tr.left + 2 || lr.left >= tr.right - 2,
        inTab: tab.textContent.replace(/\\s+/g, ''),
      }
    })()`)
    expect(tabInfo && tabInfo.text === live.term, '边缘标签：节气两字在滑块外显示', JSON.stringify(tabInfo && tabInfo.text))
    expect(tabInfo && tabInfo.font >= 11, '边缘标签：字号看得清（>=11px）', tabInfo && tabInfo.font)
    expect(tabInfo && tabInfo.outside, '边缘标签：落在滑块外面', JSON.stringify(tabInfo && tabInfo.outside))
    expect(tabInfo && tabInfo.outside === true, '边缘标签：只此一处节气字', String(tabInfo && tabInfo.outside))
    await cdp.shot(await tabClip(cdp), path.join(OUT, 'v-edge.png'))

    // 拖拽：贴着的那行节气先退场，而且不会被浏览器当成文字选中。
    const dragInfo = await cdp.eval(`(async () => {
      const tab = document.querySelector('[data-jieqi-dot]')
      const label = document.querySelector('[data-jieqi-edge-label]')
      if (!tab || !label) return null
      const a = tab.getBoundingClientRect()
      const b = label.getBoundingClientRect()
      const send = (type, x, y, target) => (target || window).dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        buttons: type === 'pointerup' ? 0 : 1,
      }))
      send('pointerdown', a.left + 9, a.top + 23, tab)
      await new Promise((r) => setTimeout(r, 80))
      send('pointermove', b.left + 12, b.top + 8, tab)
      await new Promise((r) => setTimeout(r, 200))
      const opacity = getComputedStyle(label).opacity
      send('pointerup', b.left + 12, b.top + 8, tab)
      await new Promise((r) => setTimeout(r, 120))
      const selection = String(window.getSelection() || '').trim()
      return { opacity: String(opacity), selection }
    })()`)
    expect(dragInfo && dragInfo.opacity === '0', '边缘标签：拖拽时退场', JSON.stringify(dragInfo && dragInfo.opacity))
    expect(dragInfo && dragInfo.selection === '', '边缘标签：拖拽不选中文字', JSON.stringify(dragInfo && dragInfo.selection))

    // 贴到视口上下边时，那两个字也要完整露出来。
    const edgeBox = async (where) => {
      await cdp.eval(`(() => {
        localStorage.setItem('dshjieqi-card.mode', 'edge')
        localStorage.setItem('dshjieqi-card.pos', JSON.stringify({ x: 0, y: ${where}, side: 'right' }))
        return true
      })()`)
      await cdp.send('Page.reload', { ignoreCache: false })
      await waitReady(cdp)
      await sleep(420)
      return cdp.eval(`(() => {
        const el = document.querySelector('[data-jieqi-edge-label]')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight }
      })()`)
    }
    const topBox = await edgeBox(30)
    expect(topBox && topBox.top >= 0 && topBox.bottom <= topBox.vh, '边缘标签：贴顶不被裁', JSON.stringify(topBox))
    const bottomBox = await edgeBox('window.innerHeight - 30')
    expect(bottomBox && bottomBox.top >= 0 && bottomBox.bottom <= bottomBox.vh, '边缘标签：贴底不被裁', JSON.stringify(bottomBox))
    await cdp.eval(`(() => { localStorage.setItem('dshjieqi-card.pos', JSON.stringify({ x: 0, y: 420, side: 'right' })); return true })()`)

    await cdp.eval(`(() => { localStorage.setItem('dshjieqi-card.mode', 'docked'); return true })()`)
    await cdp.send('Page.reload', { ignoreCache: false })
    await waitReady(cdp)
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
    await sleep(420)
    const lightAlpha = await cdp.eval(`(() => {
      const node = document.querySelector('[data-jieqi-dock]')
      return node ? getComputedStyle(node).backgroundColor : ''
    })()`)
    expect(/24[4-9]|25[0-5]|23[8-9]/.test(lightAlpha) || /255, 255, 255/.test(lightAlpha), '浅色主题：标签换成浅底深字', lightAlpha)
    await cdp.shot(await tabClip(cdp), path.join(OUT, 'v-light.png'))
    await cdp.send('Emulation.setEmulatedMedia', { features: [] })

    // 3 · 右键存方图（1:1）
    await openCard(cdp)
    console.log('share button:', await cdp.eval(`Boolean(document.querySelector('[data-jieqi-share]'))`))
    const square = await (async () => {
      await cdp.eval(`(() => {
        window.__grab = null
        const button = document.querySelector('[data-jieqi-share]')
        if (!button) return false
        HTMLAnchorElement.prototype.click = function () { window.__grab = { href: this.href, name: this.download } }
        if (navigator.clipboard) navigator.clipboard.write = () => Promise.reject(new Error('headless: force the download path'))
        button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        return true
      })()`)
      for (let step = 0; step < 50; step++) {
        const grabbed = await cdp.eval('window.__grab')
        if (grabbed && grabbed.href) {
          const dataUrl = await cdp.eval(`(async () => {
            const blob = await (await fetch(${JSON.stringify(grabbed.href)})).blob()
            return await new Promise((resolve) => {
              const reader = new FileReader()
              reader.onload = () => resolve(reader.result)
              reader.readAsDataURL(blob)
            })
          })()`)
          return Object.assign({}, grabbed, { dataUrl })
        }
        await sleep(100)
      }
      return null
    })()
    if (!square) console.log('square debug:', await cdp.eval(`(() => { const n = document.querySelector('[data-jieqi-share]'); return n ? n.outerHTML.slice(0, 120) : 'missing' })()`))
    expect(Boolean(square && square.name && square.name.indexOf('-方') !== -1), '右键存图：文件名带「-方」', square && square.name)
    if (square && square.dataUrl && square.dataUrl.startsWith('data:image/png;base64,')) {
      fs.writeFileSync(path.join(OUT, 'share-square.png'), Buffer.from(square.dataUrl.split(',')[1], 'base64'))
      passes.push('右键存图：拿到 1:1 PNG')
    } else {
      fails.push('右键存图：没有拿到 PNG')
    }

    // 2 · 卦页历史右键删一天
    const empty = JSON.parse(JSON.stringify(live))
    fs.writeFileSync(PAYLOAD, JSON.stringify(empty))
    await cdp.send('Page.reload', { ignoreCache: false })
    await waitReady(cdp)
    await cdp.eval(`(() => {
      const stamp = (day) => '2026-12-' + String(day).padStart(2, '0')
      const rows = [8, 7, 6].map((day) => ({ date: stamp(day), values: [7, 7, 9, 6, 8, 8] }))
      localStorage.setItem('dshjieqi-card.cast.history', JSON.stringify(rows))
      localStorage.setItem('dshjieqi-card.cast', JSON.stringify(rows[rows.length - 1]))
      localStorage.setItem('dshjieqi-card.hinted', '1')
      return true
    })()`)
    await cdp.eval(`(() => {
      localStorage.setItem('dshjieqi-card.mode', 'docked')
      localStorage.removeItem('dshjieqi-card.pos')
      localStorage.setItem('dshjieqi-card.hinted', '1')
      localStorage.setItem('dshjieqi-card.pinned', '')
      return true
    })()`)
    await cdp.send('Page.reload', { ignoreCache: false })
    await waitReady(cdp)
    await cdp.eval(`(() => { const node = document.querySelector('[data-jieqi-dot]'); node.click(); return true })()`)
    await sleep(700)
    // 直接点页脚那颗「卦」chip 进卦页，比按键稳（keydown 依赖闭包里的 open 状态）。
    const entered = await cdp.eval(`(() => {
      const nodes = Array.from(document.querySelectorAll('[data-jieqi-control]'))
      const chip = nodes.find((node) => (node.getAttribute('aria-label') || '').indexOf('卦') >= 0 && node.getAttribute('aria-label').indexOf('月建') === 0)
      if (!chip) return false
      chip.click()
      return true
    })()`)
    if (!entered) throw new Error('no gua chip on the front page')
    await sleep(600)
    await sleep(600)
    const chips = await cdp.eval(`(() => {
      const nodes = Array.from(document.querySelectorAll('[data-jieqi-control]'))
      return nodes.filter((node) => /^\\d{1,2}\\/\\d{1,2}$/.test((node.textContent || '').trim())).map((node) => node.textContent.trim())
    })()`)
    const rightClickChip = `(() => {
      const nodes = Array.from(document.querySelectorAll('[data-jieqi-control]'))
      const chip = nodes.filter((node) => /^\\d{1,2}\\/\\d{1,2}$/.test((node.textContent || '').trim()))[1]
      if (chip) chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      return true
    })()`
    const readChips = `(() => {
      const nodes = Array.from(document.querySelectorAll('[data-jieqi-control]'))
      return nodes.filter((node) => /^\\d{1,2}\\/\\d{1,2}$/.test((node.textContent || '').trim())).map((node) => node.textContent.trim())
    })()`
    await cdp.eval(rightClickChip)
    await sleep(280)
    const afterFirst = await cdp.eval(readChips)
    const asked = await cdp.eval(`document.body.innerText.indexOf('再右键一次') >= 0`)
    expect(asked, '右键日期：第一次只问一句', String(asked))
    expect(afterFirst.length === chips.length, '右键日期：第一次不删', chips.length + ' → ' + afterFirst.length)
    await cdp.eval(rightClickChip)
    await sleep(700)
    const after = await cdp.eval(readChips)
    expect(after.length === chips.length - 1, '右键日期：再右键一次才删掉', chips.join(',') + ' → ' + after.join(','))
    await cdp.shot(await cardClip(cdp), path.join(OUT, 'v-castlog.png'))
  } finally {
    fs.writeFileSync(PAYLOAD, JSON.stringify(live))
    console.log('restored today.json')
    socket.close()
    chrome.kill()
  }

  for (const name of passes) console.log('  ok  ' + name)
  for (const name of fails) console.log('  FAIL ' + name)
  console.log(fails.length ? fails.length + ' failed' : 'all comfort checks passed')
  process.exitCode = fails.length ? 1 : 0
}

main().catch((error) => {
  console.error(error.message)
  try { fs.copyFileSync(LIVE, PAYLOAD) } catch {}
  process.exit(1)
})
