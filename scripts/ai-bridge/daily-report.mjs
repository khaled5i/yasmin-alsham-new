// التقرير اليومي للمساعد الذكي — يعمل داخل الجسر (bridge.mjs) بلا طلب من أحد.
//
// كيف يبدأ من نفسه: الجسر ينادي tick() في كل دورة، وهي تفحص مرة كل دقيقة:
//   1. لا يوجد تقرير لليوم (بتوقيت الرياض) وحان الموعد (AI_BRIDGE_REPORT_HOUR، افتراضيًا 7 صباحًا) ⇒ ينشئه.
//      إن كان الكمبيوتر مطفأ وقت الموعد، يُنشأ التقرير عند أول تشغيل بعده في اليوم نفسه.
//   2. يوجد تقرير بحالة pending (ضُغط «تحديث» في الصفحة) ⇒ يعيد حسابه ويكتب الملخص.
// الأرقام من src/lib/assistant/daily-report.ts (استعلامات ثابتة)، وOpus يكتب الملخص فقط.
// إن تعذّر Opus يُحفظ التقرير بأرقامه بلا ملخص؛ التقرير لا يتعطل بسببه.
//
// تجربة بلا كتابة في القاعدة: node … bridge.mjs --daily-report

import path from 'node:path'
import { pathToFileURL } from 'node:url'

const CHECK_MS = 60_000
const RETRY_AFTER_ERROR_MS = 10 * 60_000

export async function loadDailyReportLib(root) {
  return import(pathToFileURL(path.join(root, 'src', 'lib', 'assistant', 'daily-report.ts')).href)
}

/**
 * db: عميل الخدمة · env: إعدادات .env.local · host: اسم الكمبيوتر · log: سجل الجسر
 * askOpus(system, text) ⇒ { text, model } (يرمي إن لم يتوفر Opus) · webpush: مكتبة web-push أو null
 */
export async function createDailyReporter({ root, db, env, host, log, askOpus, webpush }) {
  const lib = await loadDailyReportLib(root)
  const table = lib.DAILY_REPORTS_TABLE
  const startHour = Math.max(0, Math.min(23, Number(env.AI_BRIDGE_REPORT_HOUR ?? 7) || 0))
  let nextCheck = 0
  let busy = false

  const pushReady = (() => {
    const publicKey = (env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '').trim()
    const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim()
    const subject = (env.VAPID_SUBJECT ?? '').trim()
    if (!webpush || !publicKey || !privateKey || !subject) return false
    try { webpush.setVapidDetails(subject, publicKey, privateKey); return true } catch (error) {
      log('daily report: VAPID refused', String(error?.message || error).slice(0, 200))
      return false
    }
  })()

  /** إشعار الهاتف: للمدير الأكبر ومن يملك صلاحية «التقارير» على الأجهزة المشتركة في الإشعارات. */
  async function notify(facts) {
    if (!pushReady) return 0
    const { data: subscriptions } = await db.from('staff_push_subscriptions').select('id, user_id, endpoint, p256dh, auth')
    if (!subscriptions?.length) return 0
    const ids = [...new Set(subscriptions.map(sub => sub.user_id))]
    const { data: users } = await db.from('users').select('id, role, is_active').in('id', ids)
    const allowed = new Set()
    for (const user of users ?? []) {
      if (!user.is_active) continue
      if (user.role === 'admin') { allowed.add(user.id); continue }
      if (user.role !== 'worker') continue
      const { data, error } = await db.rpc('staff_can_user', { p_user_id: user.id, p_keys: ['reports.view'] })
      if (!error && data === true) allowed.add(user.id)
    }
    const body = JSON.stringify({ title: 'تقرير اليوم', body: lib.dailyReportHeadline(facts), url: lib.DAILY_REPORT_PATH, tag: 'daily-report' })
    let sent = 0
    await Promise.all(subscriptions.map(async sub => {
      if (!allowed.has(sub.user_id)) return
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, { TTL: 12 * 3600, urgency: 'normal', timeout: 8000 })
        sent++
      } catch (error) {
        if (error?.statusCode === 404 || error?.statusCode === 410) await db.from('staff_push_subscriptions').delete().eq('id', sub.id)
        else log('daily report: push failed', error?.statusCode ?? '', String(error?.message || error).slice(0, 200))
      }
    }))
    return sent
  }

  /** الأرقام ثم الملخص. لا يكتب شيئًا؛ يرمي إن فشلت قراءة الأرقام فقط. */
  async function build(date) {
    const facts = await lib.collectDailyFacts(db, date)
    let summary = null
    let model = null
    let note = null
    try {
      const reply = await askOpus(lib.DAILY_REPORT_SYSTEM, lib.dailyReportMaterial(facts))
      summary = lib.cleanDailySummary(reply.text)
      model = reply.model
      if (!summary) note = 'لم يُكتب الملخص: رد فارغ'
    } catch (error) {
      note = `لم يُكتب الملخص: ${String(error?.message || error).slice(0, 200)}`
    }
    return { facts, summary, model, note }
  }

  async function generate(id, date, { shouldNotify }) {
    const started = Date.now()
    const update = patch => db.from(table).update(patch).eq('id', id)
    try {
      const { facts, summary, model, note } = await build(date)
      await update({ status: 'done', facts, summary, model, error: note, finished_at: new Date().toISOString() })
      log('daily report done', date, `${Math.round((Date.now() - started) / 1000)}s`, summary ? `summary by ${model}` : note)
      if (shouldNotify) {
        const sent = await notify(facts)
        await update({ notified_at: new Date().toISOString() })
        log('daily report: push sent to', sent, 'device(s)')
      }
    } catch (error) {
      const message = String(error?.message || error).slice(0, 300)
      log('daily report failed', date, message)
      await update({ status: 'failed', error: message, finished_at: new Date().toISOString() })
    }
  }

  async function check() {
    const { date, hour } = lib.riyadhNow()
    const { data: row, error } = await db.from(table).select('id, status, notified_at, finished_at').eq('report_date', date).maybeSingle()
    if (error) throw new Error(error.message)
    const claim = { status: 'processing', started_at: new Date().toISOString(), bridge_host: host }

    if (!row) {
      if (hour < startHour) return
      // report_date فريد: إن سبقنا أحد (ضغطة «تحديث» في اللحظة نفسها) يفشل الإدراج ونلتقطه في الفحص التالي.
      const { data: created, error: insertError } = await db.from(table).insert({ report_date: date, ...claim }).select('id')
      if (insertError || !created?.length) return
      await generate(created[0].id, date, { shouldNotify: true })
      return
    }
    // تقرير جاهز لم يُرسل إشعاره (حُدّث يدويًا قبل موعد الصباح): يُرسل الإشعار عند الموعد.
    if (row.status === 'done' && !row.notified_at && hour >= startHour) {
      const { data: full } = await db.from(table).select('facts').eq('id', row.id).maybeSingle()
      if (full?.facts) {
        const sent = await notify(full.facts)
        await db.from(table).update({ notified_at: new Date().toISOString() }).eq('id', row.id)
        log('daily report: push sent to', sent, 'device(s)')
      }
      return
    }
    // فشل سابق (مثلًا الشبكة لم تتصل بعد عند تشغيل الكمبيوتر): يعاد بعد 10 دقائق.
    const retryFailed = row.status === 'failed' && (!row.finished_at || Date.now() - Date.parse(row.finished_at) > RETRY_AFTER_ERROR_MS)
    if (row.status !== 'pending' && !retryFailed) return
    const { data: claimed } = await db.from(table).update(claim).eq('id', row.id).eq('status', row.status).select('id')
    if (!claimed?.length) return
    // تحديث يدوي: لا إشعار ثانٍ إن أُرسل إشعار اليوم؛ وقبل موعد الصباح لا إشعار أصلًا.
    await generate(row.id, date, { shouldNotify: !row.notified_at && hour >= startHour })
  }

  // تقرير بقي «قيد الإنشاء» من تشغيل سابق انقطع على هذا الكمبيوتر: يعاد.
  const { error: resetError } = await db.from(table).update({ status: 'pending' }).eq('status', 'processing').eq('bridge_host', host)
  if (resetError) log('daily report: table not ready (apply migration 20261205120000?)', resetError.message.slice(0, 200))

  return {
    isBusy: () => busy,
    build,
    lib,
    async tick() {
      if (busy || Date.now() < nextCheck) return
      nextCheck = Date.now() + CHECK_MS
      busy = true
      try {
        await check()
      } catch (error) {
        nextCheck = Date.now() + RETRY_AFTER_ERROR_MS
        log('daily report: check failed', String(error?.message || error).slice(0, 300))
      } finally {
        busy = false
      }
    },
  }
}
