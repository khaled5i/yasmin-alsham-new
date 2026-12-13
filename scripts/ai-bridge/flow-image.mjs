// محرّك flow: نانو بنانا 3 من Google Flow باشتراك جوجل (قرار المالك 2026-12-10: Flow أوقع وأدق في أغلب الطلبات،
// ويرسم مع Codex في الوقت نفسه). Flow بلا API رسمي، وطلب التوليد موقّع بـ reCAPTCHA داخل المتصفح،
// فالجسر يقود واجهته في نافذة كروم خاصة (بروفايل منفصل ومنفذ تصحيح محلي) سجّل فيها المالك دخوله مرة واحدة.
// الإعدادات المعتمدة من التجربة: Nano Banana 3، صورة، 3:2، 2K، تفكير مرتفع، x1؛ والمراجع تُرفق بالترتيب نفسه.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { FLOW_HOME, attachFlowTab, connect, ensureChrome, sleep } from './flow-cdp.mjs'

const STATE_FILE = path.join(FLOW_HOME, 'flow-state.json')
const DOWNLOADS = path.join(FLOW_HOME, 'flow-downloads')
const HOME_URL = 'https://flow.google.com/'

const readState = () => { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch { return {} } }
const writeState = state => { fs.mkdirSync(FLOW_HOME, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)) }

// ---------------------------------------------------------------- محدِّدات الواجهة (مستقلة عن لغة الواجهة قدر الإمكان: أسماء أيقونات Material)

const JS = {
  // زر بنص أيقونة معيّن (مثل arrow_forward)، اختياريًا داخل عنصر.
  iconButton: (icon, within = 'document') => `[...(${within}).querySelectorAll('button')].find(b => b.innerText.trim().split(/\\s+/)[0] === ${JSON.stringify(icon)} && b.getBoundingClientRect().width > 0)`,
  editor: `document.querySelector('.ProseMirror[contenteditable=true]')`,
  // شريط الطلب: أقرب حاوية للمحرر فيها زر الإرسال.
  promptBar: `(() => { let el = document.querySelector('.ProseMirror[contenteditable=true]'); while (el && ![...el.querySelectorAll('button')].some(b => b.innerText.trim() === 'arrow_forward')) el = el.parentElement; return el })()`,
  overlay: `document.querySelector('.cdk-overlay-container')`,
}
JS.sendButton = JS.iconButton('arrow_forward', JS.promptBar)
JS.ingredientsButton = JS.iconButton('add', JS.promptBar)
JS.settingsButton = `[...${JS.promptBar}.querySelectorAll('button')].find(b => /crop_|Nano Banana/i.test(b.innerText))`
// زر «إضافة وسائط» في الرأس: زر add يفتح قائمة، خارج شريط الطلب.
JS.mediaMenuButton = `[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'add' && b.getBoundingClientRect().width > 0 && !${JS.promptBar}?.contains(b) && /menu-trigger/.test(b.className))`
JS.menuItem = prefix => `[...document.querySelectorAll('.cdk-overlay-container [role=menuitem], .cdk-overlay-container [role=menuitemradio]')].find(b => b.innerText.trim().startsWith(${JSON.stringify(prefix)}) && !b.disabled)`

// ---------------------------------------------------------------- المحرّك

export function createFlowEngine({ env = {}, log = () => {} } = {}) {
  const port = Number(env.AI_BRIDGE_FLOW_PORT || 9339)
  let queue = Promise.resolve()
  let chain = 0

  /** طلب واحد في كل مرة: النافذة والمشروع واحد. */
  function draw(...args) {
    const ticket = ++chain
    // سقف كلي (مهلة الطلب + دقيقة) حتى لا يعلق الطابور إن تجمّد كروم.
    const limit = (args[2] || 420_000) + 60_000
    const run = queue.then(() => Promise.race([
      drawOnce(ticket, ...args),
      new Promise((_, reject) => setTimeout(() => reject(new Error('flow: timed out')), limit).unref?.()),
    ]))
    queue = run.catch(() => {})
    return run
  }

  async function drawOnce(ticket, promptText, references, timeoutMs) {
    const ws = await ensureChrome({ port, env, url: HOME_URL })
    const cdp = await connect(ws)
    let page = null
    const began = Date.now()
    const deadline = began + timeoutMs
    const left = () => Math.max(5_000, deadline - Date.now())
    try {
      ({ page } = await attachFlowTab(cdp, { url: readState().projectUrl || HOME_URL }))
      fs.mkdirSync(DOWNLOADS, { recursive: true })
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: DOWNLOADS, eventsEnabled: true })
      // اعتراض نافذة اختيار الملفات يمنع لوحة الإعدادات من الفتح، فيُفعَّل وقت الرفع فقط.
      await page.send('Page.setInterceptFileChooserDialog', { enabled: false })

      await openProject(page)
      await ensureSettings(page)
      const names = await uploadReferences(cdp, page, references, left)
      await attachIngredients(page, names)
      await typePrompt(page, promptText)
      // إضافة المراجع قد تغيّر النسبة في Flow؛ تحقّق أخير قبل الإرسال.
      const late = await ensureSettings(page)
      if (late.length) log('flow: settings changed after attaching references', late.join(','))
      await checkSettings(page)
      log('flow: ready', `#${ticket}`, `${Math.round((Date.now() - began) / 1000)}s`)

      const before = await markTiles(page, left)
      log('flow: sending', `#${ticket}`, `${names.length} refs`, `${promptText.length} chars`)
      await page.clickElement(JS.sendButton, 'send button')
      // الشبكة تعرض البطاقات القديمة على دفعات: صورة قديمة ظهرت بعد التعليم أُخذت مرة كأنها النتيجة بعد 0.3 ثانية
      // (طلب 2208، 2026-12-13). لا توليد ينتهي بأقل من 20 ثانية، فكل ما يظهر في أول 8 ثوانٍ قديم.
      await sleep(8_000)
      const seen = await page.evaluate(`[...document.querySelectorAll('img[data-media-id]')].map(img => img.getAttribute('data-media-id'))`)
      const mediaId = await waitForResult(page, [...before, ...seen], left())
      log('flow: generated', `#${ticket}`, `${Math.round((Date.now() - began) / 1000)}s`)
      const file = await download(cdp, page, mediaId, left())
      return file
    } catch (error) {
      if (page) {
        try {
          const shot = path.join(DOWNLOADS, `error-${Date.now()}.jpg`)
          await page.screenshot(shot)
          log('flow: error screenshot', shot)
        } catch { /* تجاهل */ }
      }
      throw error
    } finally {
      cdp.close()
      cleanupDownloads()
    }
  }

  /** يفتح مشروع الجسر في Flow، وينشئه إن لم يوجد. */
  async function openProject(page) {
    const state = readState()
    const url = state.projectUrl || HOME_URL
    await page.send('Page.navigate', { url })
    await page.waitUntil(`document.readyState === 'complete'`, 30_000, 'page load')
    await sleep(1500)
    const href = await page.evaluate('location.href')
    if (/accounts\.google\.com|\/about/.test(href)) throw new Error('flow: not signed in — open the Flow Chrome window and sign in to Google')
    if (!/\/project\//.test(href)) {
      // إنشاء مشروع جديد من الصفحة الرئيسية (زر «مشروع جديد» بأيقونة add).
      await page.clickElement(`[...document.querySelectorAll('button')].find(b => /^add\\b/.test(b.innerText.trim()) && b.getBoundingClientRect().width > 80)`, 'new project button')
      await page.waitUntil(`/\\/project\\//.test(location.href)`, 30_000, 'new project')
      writeState({ ...state, projectUrl: (await page.evaluate('location.href')).replace(/\/edit\/.*$/, ''), createdAt: new Date().toISOString() })
      log('flow: created project', readState().projectUrl)
    }
    await page.waitUntil(`Boolean(${JS.editor}) && Boolean(${JS.sendButton})`, 45_000, 'prompt box')
    // نوافذ ترحيب أو قوائم مفتوحة من قبل.
    await page.key('Escape')
    await sleep(300)
  }

  /** يتحقق من: صورة، Nano Banana 3، 3:2، 2K، تفكير مرتفع، x1؛ ويصحّح ما اختلف. */
  async function ensureSettings(page) {
    const summary = await page.evaluate(`(${JS.settingsButton})?.innerText || ''`)
    // النقرة الأولى أحيانًا لا تفتح اللوحة (الصفحة ما زالت تُحمّل، أو أغلقت نقرةٌ لوحةً مفتوحة): حتى 3 محاولات.
    const panelOpen = `document.querySelectorAll('.cdk-overlay-container [role=radio]').length >= 4`
    for (let attempt = 1; !(await page.evaluate(panelOpen)); attempt++) {
      await page.clickElement(JS.settingsButton, 'settings button')
      try {
        await page.waitUntil(panelOpen, 5_000, 'settings panel')
      } catch (error) {
        if (attempt >= 3) throw error
        log('flow: settings panel did not open, retrying', attempt)
        await page.key('Escape')
        await sleep(1500)
      }
    }
    const radios = `[...document.querySelectorAll('.cdk-overlay-container [role=radio]')]`
    const pick = async (expression, what) => {
      const checked = await page.evaluate(`(${expression})?.getAttribute('aria-checked') === 'true'`)
      if (checked) return false
      await page.clickElement(expression, what)
      await sleep(600)
      return true
    }
    const changed = []
    if (await pick(`${radios}.find(b => b.innerText.trim().startsWith('image'))`, 'image mode')) changed.push('image')
    // بعد «صورة» يكون الترتيب: 1k، 2k، ثم مستويات التفكير الثلاثة (منخفض، متوسط، مرتفع)، ثم x1..x4.
    if (await pick(`${radios}.find(b => b.innerText.trim() === '2k')`, '2k')) changed.push('2k')
    if (await pick(`${radios}.find(b => b.innerText.trim() === 'x1')`, 'x1')) changed.push('x1')
    if (await pick(`(() => { const all = ${radios}; const i = all.findIndex(b => b.innerText.trim() === '2k'); return all[i + 3] })()`, 'high thinking')) changed.push('thinking')
    const panelButtons = `[...document.querySelectorAll('.cdk-overlay-container button')]`
    const model = await page.evaluate(`(${panelButtons}.find(b => /Nano Banana/.test(b.innerText)))?.innerText.replace(/arrow_drop_down|🍌/g, '').trim() || ''`)
    if (model !== 'Nano Banana 3') {
      await page.clickElement(`${panelButtons}.find(b => /Nano Banana/.test(b.innerText))`, 'model menu')
      await sleep(600)
      await page.clickElement(`[...document.querySelectorAll('.cdk-overlay-container [role=menuitem]')].find(b => b.innerText.replace('🍌', '').trim() === 'Nano Banana 3')`, 'Nano Banana 3')
      await sleep(600)
      changed.push('model')
    }
    const ratio = await page.evaluate(`(${panelButtons}.find(b => /^\\d+:\\d+/.test(b.innerText.trim())))?.innerText.trim() || ''`)
    if (!ratio.startsWith('3:2')) {
      await page.clickElement(`${panelButtons}.find(b => /^\\d+:\\d+/.test(b.innerText.trim()))`, 'aspect menu')
      await sleep(600)
      await page.clickElement(`[...document.querySelectorAll('.cdk-overlay-container [role=menuitemradio]')].find(b => b.innerText.trim().startsWith('3:2'))`, '3:2')
      await sleep(600)
      changed.push('3:2')
    }
    // Escape لا يغلق اللوحة؛ النقر على زر الإعدادات نفسه يغلقها.
    if (await page.evaluate(`document.querySelectorAll('.cdk-overlay-container [role=radio]').length > 0`)) {
      await page.clickElement(JS.settingsButton, 'settings button')
      await sleep(500)
    }
    if (changed.length) log('flow: settings fixed', changed.join(','), `(was: ${summary.replace(/\s+/g, ' ').trim()})`)
    return changed
  }

  /** الزر يلخّص الإعدادات: Nano Banana 3 + crop_3_2 + x1. */
  async function checkSettings(page) {
    const summary = (await page.evaluate(`(${JS.settingsButton})?.innerText || ''`)).replace(/\s+/g, ' ')
    if (!/Nano Banana 3(?! Lite)/.test(summary) || !/crop_3_2/.test(summary) || !/\bx1\b/.test(summary)) throw new Error(`flow: settings are wrong before sending (${summary})`)
  }

  /** يرفع صور المراجع بأسماء فريدة (لتُختار بالبحث لاحقًا) وينتظر انتهاء رفعها. */
  async function uploadReferences(cdp, page, references, left) {
    const tag = randomUUID().slice(0, 8)
    const dir = path.join(DOWNLOADS, `up-${tag}`)
    fs.mkdirSync(dir, { recursive: true })
    const names = references.map((file, index) => {
      const name = `yb-${tag}-${String(index + 1).padStart(2, '0')}.jpg`
      fs.copyFileSync(file, path.join(dir, name))
      return name
    })
    try {
      await page.send('Page.setInterceptFileChooserDialog', { enabled: true })
      const chooser = cdp.waitFor(message => message.method === 'Page.fileChooserOpened', 15_000, 'file chooser')
      chooser.catch(() => {})
      await page.clickElement(JS.mediaMenuButton, 'add media button')
      await sleep(600)
      await page.clickElement(JS.menuItem('upload'), 'upload menu item')
      const opened = await chooser
      await page.send('DOM.setFileInputFiles', { files: names.map(name => path.join(dir, name)), backendNodeId: opened.params.backendNodeId })
      // كل اسم يظهر كبطاقة في المشروع، وتنتهي نسبة الرفع.
      // البطاقة تظهر باسمها فور بدء الرفع (مع نسبة «%27»)؛ الانتهاء = صورة بمعرّف داخل بطاقتها.
      await page.waitUntil(`${JSON.stringify(names)}.every(name => { const img = document.querySelector('flow-grid-tile-container[aria-label=' + JSON.stringify(name) + '] img[data-media-id]'); return img && img.complete && img.naturalWidth > 0 })`, Math.min(left(), 180_000), 'reference upload', 1000)
      await sleep(1000)
      return names
    } finally {
      await page.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {})
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  /** يضيف المراجع إلى مربّع الطلب بالترتيب: زر المكوّنات ← البحث بالاسم ← الخيار الوحيد. */
  async function attachIngredients(page, names) {
    for (const [index, name] of names.entries()) {
      await page.clickElement(JS.ingredientsButton, 'ingredients button')
      await page.waitUntil(`Boolean(document.querySelector('.cdk-overlay-container input[type=text], .cdk-overlay-container input:not([type])'))`, 10_000, 'ingredients search')
      await page.evaluate(`(() => { const input = document.querySelector('.cdk-overlay-container input[type=text], .cdk-overlay-container input:not([type])'); input.focus(); input.select(); return true })()`)
      await page.insertText(name)
      const option = `(() => { const options = [...document.querySelectorAll('.cdk-overlay-container [role=listbox] [role=option]')]; return options.length === 1 && options[0].innerText.includes(${JSON.stringify(name)}) ? options[0] : null })()`
      await page.waitUntil(`Boolean(${option})`, 15_000, `ingredient ${name}`)
      await page.clickElement(option, `ingredient ${name}`)
      await sleep(800)
      // بعض الإصدارات تُبقي النافذة مفتوحة وتنتظر «إضافة إلى الطلب».
      const stillOpen = await page.evaluate(`Boolean(document.querySelector('.cdk-overlay-container [role=listbox]'))`)
      if (stillOpen) {
        await page.clickElement(`[...document.querySelectorAll('.cdk-overlay-container button')].filter(b => b.getBoundingClientRect().width > 120).pop()`, 'add to prompt')
        await sleep(800)
      }
      const count = await page.evaluate(`[...${JS.promptBar}.querySelectorAll('img')].length`)
      if (count < index + 1) throw new Error(`flow: reference ${index + 1} was not attached (${count} in prompt box)`)
    }
  }

  /** يلصق الوصف في المحرر (حدث لصق، كما يفعل Ctrl+V)، ويتحقق أنه وصل كاملًا. */
  async function typePrompt(page, text) {
    await page.clickElement(JS.editor, 'prompt box')
    await page.evaluate(`(() => { const editor = ${JS.editor}; editor.focus(); const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(text)}); editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return true })()`)
    await sleep(800)
    const got = await page.evaluate(`(${JS.editor}).innerText.replace(/\\s+/g, '').length`)
    const want = text.replace(/\s+/g, '').length
    if (got < want * 0.98) throw new Error(`flow: prompt did not paste fully (${got}/${want})`)
    await page.waitUntil(`!(${JS.sendButton}).disabled`, 10_000, 'send button enabled')
  }

  /**
   * قبل الإرسال: ينتظر انتهاء أي توليد سابق ما زال يعمل في المشروع (مثلًا من محاولة قُطعت)،
   * ثم يحفظ معرّفات الصور الموجودة ويعلّم البطاقات، فالنتيجة = صورة جديدة ليست مرجعًا مرفوعًا.
   */
  async function markTiles(page, left) {
    await page.waitUntil(`![...document.querySelectorAll('flow-grid-tile-container')].some(t => !t.querySelector('img[data-media-id]') && /%\\s*\\d+|\\d+\\s*%/.test(t.innerText))`, Math.min(left(), 300_000), 'previous generation to finish', 2000)
    return page.evaluate(`(() => { document.querySelectorAll('flow-grid-tile-container').forEach(t => t.setAttribute('data-yb-old', '1')); return [...document.querySelectorAll('img[data-media-id]')].map(img => img.getAttribute('data-media-id')) })()`)
  }

  /** ينتظر بطاقة جديدة فيها صورة. الفشل = بطاقة جديدة بلا صورة ولا نسبة تقدّم، وفيها أيقونة خطأ. */
  async function waitForResult(page, before, timeoutMs) {
    const expression = `(() => {
      const known = new Set(${JSON.stringify(before)})
      // البطاقات المرفوعة تحمل اسم ملفها (yb-….jpg)، والمولّدة تحمل عنوانًا يكتبه Flow.
      const generated = t => !/\\.(jpe?g|png|webp)$/i.test(t.getAttribute('aria-label') || '')
      for (const tile of document.querySelectorAll('flow-grid-tile-container')) {
        const img = tile.querySelector('img[data-media-id]')
        if (img && generated(tile) && !known.has(img.getAttribute('data-media-id')) && img.complete && img.naturalWidth > 0) return { id: img.getAttribute('data-media-id') }
      }
      const fresh = [...document.querySelectorAll('flow-grid-tile-container:not([data-yb-old])')].filter(generated)
      for (const tile of fresh) {
        if (tile.querySelector('img[data-media-id]') || /%\\s*\\d+|\\d+\\s*%/.test(tile.innerText)) continue
        const icons = [...tile.querySelectorAll('mat-icon, i, [class*=icon], [class*=symbol]')].map(el => el.textContent.trim())
        if (icons.some(icon => /^(error|error_outline|warning|report|block|gpp_bad|sentiment_dissatisfied)$/.test(icon))) return { error: tile.innerText.replace(/\\s+/g, ' ').slice(0, 200) }
      }
      return null
    })()`
    const result = await page.waitUntil(expression, timeoutMs, 'generated image', 2000)
    if (result.error) throw new Error(`flow: generation failed (${result.error})`)
    return result.id
  }

  /** يفتح الصورة المولّدة وينزّلها بحجمها الأصلي (2K). */
  async function download(cdp, page, mediaId, timeoutMs) {
    await page.clickElement(`document.querySelector('img[data-media-id=${JSON.stringify(mediaId)}]')`, 'generated tile')
    await page.waitUntil(`/\\/edit\\//.test(location.pathname) && Boolean(${JS.iconButton('download')})`, 20_000, 'image view')
    await page.clickElement(JS.iconButton('download'), 'download button')
    await sleep(600)
    const begin = cdp.waitFor(message => message.method === 'Browser.downloadWillBegin', 20_000, 'download start')
    begin.catch(() => {})
    await page.clickElement(JS.menuItem('2K'), '2K download')
    const { params } = await begin
    await cdp.waitFor(message => message.method === 'Browser.downloadProgress' && message.params.guid === params.guid && message.params.state !== 'inProgress', Math.min(timeoutMs, 60_000), 'download finish')
    const file = path.join(DOWNLOADS, params.guid)
    if (!fs.existsSync(file) || fs.statSync(file).size < 10_000) throw new Error('flow: download missing')
    const out = path.join(DOWNLOADS, `flow-${mediaId.slice(0, 8)}-${Date.now()}.jpg`)
    fs.renameSync(file, out)
    // العودة إلى شبكة المشروع للطلب التالي.
    await page.send('Page.navigate', { url: readState().projectUrl || HOME_URL }).catch(() => {})
    return out
  }

  function cleanupDownloads() {
    try {
      for (const name of fs.readdirSync(DOWNLOADS)) {
        const file = path.join(DOWNLOADS, name)
        if (Date.now() - fs.statSync(file).mtimeMs > 86_400_000) fs.rmSync(file, { recursive: true, force: true })
      }
    } catch { /* تجاهل */ }
  }

  /** فحص سريع للحالة: كروم يعمل؟ مسجّل الدخول؟ */
  async function status() {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) })
      const pages = (await response.json()).filter(item => item.type === 'page')
      const flow = pages.find(item => /flow\.google\.com|labs\.google/.test(item.url))
      return { running: true, signedIn: Boolean(flow) && !/\/about|accounts\.google/.test(flow.url), url: flow?.url ?? null }
    } catch { return { running: false, signedIn: false, url: null } }
  }

  return { draw, status }
}
