// عميل CDP صغير بلا مكتبات: يتحكّم بنافذة كروم الخاصة بمحرّك Flow (منفذ تصحيح محلي، بروفايل منفصل).
// النافذة كروم عادية يسجّل فيها المالك دخوله بنفسه مرة واحدة؛ لا كلمات سر هنا ولا كوكيز تخرج من الجهاز.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WS = globalThis.WebSocket ?? require('ws')

export const FLOW_HOME = path.join(os.homedir(), '.yasmin-ai-bridge')
export const FLOW_PROFILE = path.join(FLOW_HOME, 'flow-chrome')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function findChrome(env = {}) {
  const candidates = [
    env.AI_BRIDGE_CHROME,
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean)
  return candidates.find(file => fs.existsSync(file)) ?? null
}

async function version(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2_000) })
    return response.ok ? await response.json() : null
  } catch { return null }
}

/** يشغّل نافذة كروم Flow إن لم تكن تعمل، ويعيد عنوان WebSocket للمتصفح. */
export async function ensureChrome({ port, env = {}, url = 'https://flow.google.com/' }) {
  let info = await version(port)
  if (info) return info.webSocketDebuggerUrl
  const chrome = findChrome(env)
  if (!chrome) throw new Error('flow: chrome.exe not found (set AI_BRIDGE_CHROME)')
  fs.mkdirSync(FLOW_PROFILE, { recursive: true })
  const child = spawn(chrome, [
    `--remote-debugging-port=${port}`, `--remote-allow-origins=http://127.0.0.1:${port}`,
    `--user-data-dir=${FLOW_PROFILE}`, '--no-first-run', '--no-default-browser-check',
    // النافذة تبقى تعمل وهي مصغّرة أو خلف غيرها.
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    url,
  ], { detached: true, stdio: 'ignore', windowsHide: false })
  child.unref()
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    info = await version(port)
    if (info) return info.webSocketDebuggerUrl
  }
  throw new Error('flow: chrome did not open its debug port')
}

/** اتصال CDP واحد بالمتصفح، مع جلسات مسطّحة (sessionId) للصفحات. */
export async function connect(wsUrl) {
  const socket = new WS(wsUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', () => reject(new Error('flow: CDP connect failed')), { once: true })
  })
  let nextId = 1
  const pending = new Map()
  const listeners = new Set()
  socket.addEventListener('message', event => {
    const message = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString())
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, method } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(`flow: ${method}: ${message.error.message}`))
      else resolve(message.result)
      return
    }
    for (const listener of listeners) listener(message)
  })
  socket.addEventListener('close', () => {
    for (const { reject, method } of pending.values()) reject(new Error(`flow: CDP closed during ${method}`))
    pending.clear()
  })
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject, method })
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  /** ينتظر حدثًا يحقق الشرط. */
  const waitFor = (predicate, timeoutMs, what) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error(`flow: timed out waiting for ${what}`)) }, timeoutMs)
    const listener = message => {
      if (!predicate(message)) return
      clearTimeout(timer)
      listeners.delete(listener)
      resolve(message)
    }
    listeners.add(listener)
  })
  return { send, waitFor, on: listener => { listeners.add(listener); return () => listeners.delete(listener) }, close: () => socket.close() }
}

/** صفحة واحدة: تقييم JS، نقرات حقيقية بالفأرة، كتابة، لقطة شاشة. */
export function pageApi(cdp, sessionId) {
  const send = (method, params) => cdp.send(method, params, sessionId)
  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(`flow: page script failed: ${(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '').slice(0, 300)}`)
    return result.result?.value
  }
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  /** ينقر وسط أول عنصر يعيده تعبير JS (عنصر DOM)، بعد تمريره إلى مجال الرؤية. */
  const clickElement = async (elementExpression, what) => {
    const box = await evaluate(`(() => { const el = (${elementExpression}); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null })()`)
    if (!box) throw new Error(`flow: ${what} not found`)
    await click(box.x, box.y)
  }
  const key = async (keyName, code = keyName, keyCode = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: keyCode })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: keyCode })
  }
  const insertText = text => send('Input.insertText', { text })
  /** ينتظر حتى يعيد تعبير JS قيمة صادقة. */
  const waitUntil = async (expression, timeoutMs, what, everyMs = 500) => {
    const end = Date.now() + timeoutMs
    for (;;) {
      const value = await evaluate(expression).catch(() => null)
      if (value) return value
      if (Date.now() > end) throw new Error(`flow: timed out waiting for ${what}`)
      await sleep(everyMs)
    }
  }
  const screenshot = async file => {
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 })
    fs.writeFileSync(file, Buffer.from(data, 'base64'))
    return file
  }
  return { send, evaluate, click, clickElement, key, insertText, waitUntil, screenshot }
}

/** يجد تبويب Flow (أو ينشئه) ويرتبط به. */
export async function attachFlowTab(cdp, { url }) {
  const { targetInfos } = await cdp.send('Target.getTargets')
  let target = targetInfos.find(info => info.type === 'page' && /^https:\/\/(flow\.google\.com|labs\.google|accounts\.google\.com)/.test(info.url))
  if (!target) {
    const { targetId } = await cdp.send('Target.createTarget', { url })
    target = { targetId }
  }
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
  const page = pageApi(cdp, sessionId)
  await page.send('Page.enable')
  await page.send('Runtime.enable')
  await page.send('DOM.enable')
  // تبويب في الخلفية يتباطأ؛ نجعله الظاهر في نافذته (النافذة نفسها قد تبقى مصغّرة).
  await cdp.send('Target.activateTarget', { targetId: target.targetId }).catch(() => {})
  return { page, sessionId, targetId: target.targetId }
}

export { sleep }
