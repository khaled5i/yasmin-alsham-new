/**
 * قياس اختبار الجودة (المرحلة 2 من docs/quality-supervisor/PLAN.md).
 *
 * كل بدء اختبار يفتح صفاً في quality_test_sessions عبر الدالة quality_test_session_open.
 * وقت الفتح ووقت الحفظ من ساعة القاعدة: الحفظ يُقفل الجلسة بـtrigger على جدول الاختبارات،
 * فلا يعتمد على هذا الملف. من هنا يُرسَل فقط الخط الزمني للاستئناس: متى دخل كل خطوة،
 * متى لمس كل بند أول مرة وكم مرة غيّره، وهل خرج من الصفحة.
 *
 * القياس لا يعطّل الاختبار أبداً: أي خطأ هنا (هجرة لم تُطبَّق، انقطاع) يُبتلع بصمت.
 */
import { supabase } from '@/lib/supabase'
import { readStoredDevice } from '@/lib/workshop-device-client'
import type { OrderQualityReviewStage } from '@/types/order-quality-review'

interface StepEntry { k: string; in: number; out?: number }
interface FieldEntry { first: number; n: number }

const MAX_FIELD_CHANGES = 999

export class QualityTestSessionTracker {
  private sessionId: string | null = null
  private opening: Promise<void> | null = null
  private startedAt = 0
  private steps: StepEntry[] = []
  private fields: Record<string, FieldEntry> = {}
  private hiddenCount = 0
  private hiddenMs = 0
  private hiddenSince: number | null = null
  private finished = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null

  private elapsed(): number {
    return Math.max(0, Math.round(performance.now() - this.startedAt))
  }

  private onVisibility = () => {
    if (this.finished) return
    if (document.visibilityState === 'hidden') {
      this.hiddenCount += 1
      this.hiddenSince = performance.now()
    } else if (this.hiddenSince !== null) {
      this.hiddenMs += performance.now() - this.hiddenSince
      this.hiddenSince = null
    }
  }

  start(orderId: string, stage: OrderQualityReviewStage, firstStep: string, testVersion = 1): void {
    this.startedAt = performance.now()
    this.steps = [{ k: firstStep, in: 0 }]
    document.addEventListener('visibilitychange', this.onVisibility)

    this.opening = (async () => {
      try {
        const { data, error } = await supabase.rpc('quality_test_session_open', {
          p_order_id: orderId,
          p_stage: stage,
          p_device_id: readStoredDevice()?.id ?? null,
          p_user_agent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : null,
          p_test_version: testVersion,
        })
        if (!error && typeof data === 'string') this.sessionId = data
      } catch { /* القياس اختياري */ }
    })()
  }

  /** دخول خطوة جديدة من الاختبار (يُهمل إن كانت نفس الخطوة الحالية). */
  enterStep(step: string): void {
    if (this.finished || this.steps.length === 0) return
    const current = this.steps[this.steps.length - 1]
    if (current.k === step) return
    const now = this.elapsed()
    current.out = now
    this.steps.push({ k: step, in: now })
    this.scheduleFlush()
  }

  /** لمس بند (جواب، رقم، نص): وقت أول إدخال وعدد مرات التغيير. */
  touchField(key: string): void {
    if (this.finished || this.steps.length === 0) return
    const entry = this.fields[key]
    if (entry) {
      if (entry.n < MAX_FIELD_CHANGES) entry.n += 1
    } else {
      this.fields[key] = { first: this.elapsed(), n: 1 }
    }
  }

  private timeline() {
    const hiddenNow = this.hiddenSince !== null ? performance.now() - this.hiddenSince : 0
    return {
      steps: this.steps,
      fields: this.fields,
      active_ms: Math.max(0, Math.round(this.elapsed() - this.hiddenMs - hiddenNow)),
      hidden_count: this.hiddenCount,
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => { void this.flush() }, 1500)
  }

  private async send(abandon: boolean): Promise<void> {
    if (this.opening) await this.opening
    if (!this.sessionId) return
    try {
      await supabase.rpc('quality_test_session_update', {
        p_session_id: this.sessionId,
        p_timeline: this.timeline(),
        p_abandon: abandon,
      })
    } catch { /* القياس اختياري */ }
  }

  /** يُستدعى قبل حفظ الاختبار حتى يصل الخط الزمني قبل أن تُقفل القاعدة الجلسة. */
  async flush(): Promise<void> {
    if (this.finished) return
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null }
    await this.send(false)
  }

  private stop(): void {
    this.finished = true
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null }
    document.removeEventListener('visibilitychange', this.onVisibility)
  }

  /** الاختبار حُفظ: القاعدة أقفلت الجلسة، فلا شيء يُرسَل بعدها. */
  markSaved(): void {
    this.stop()
  }

  /** أُغلق الاختبار بلا حفظ. */
  abandon(): void {
    if (this.finished) return
    const last = this.steps[this.steps.length - 1]
    if (last && last.out === undefined) last.out = this.elapsed()
    this.stop()
    void this.send(true)
  }
}
