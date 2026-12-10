import { formatWorkshopInstructions, workshopSpeechContext } from '@/lib/workshop-speech'
import { NextRequest, NextResponse } from 'next/server'
import { requireActiveStaff } from '@/lib/server/api-auth'

const SONIOX_API = 'https://api.soniox.com/v1'
const MODEL = 'stt-async-v6'
const POLL_INTERVAL_MS = 2000
const MAX_WAIT_MS = 120_000

// حدود المدخلات: الملف يُرفع إلى خدمة مدفوعة، فالحجم والنوع يُفحصان قبل الإرسال.
const MAX_AUDIO_BYTES = 25 * 1024 * 1024 // 25 ميغابايت
const ALLOWED_AUDIO_PREFIX = 'audio/'

export async function POST(request: NextRequest) {
  // SEC-05: كان هذا المسار مفتوحاً للجميع، فأي شخص يفرّغ صوتاً على حساب المالك.
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response

  const apiKey = process.env.SONIOX_API_KEY
  if (!apiKey) {
    console.error('SONIOX_API_KEY is not configured')
    return NextResponse.json({ error: 'خدمة التحويل الصوتي غير مهيأة' }, { status: 500 })
  }

  const headers = { Authorization: `Bearer ${apiKey}` }
  let fileId = ''

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const formData: any = await request.formData()
    const audioFile = formData.get('audio') as File

    if (!audioFile) {
      return NextResponse.json({ error: 'No audio file provided' }, { status: 400 })
    }

    // حقل نصي بدل ملف: بلا هذا الفحص تصبح audioFile.size غير معرّفة فتتخطّى
    // فحوص الحجم والنوع، ثم يرمي الرفع لاحقاً فيعود 500 بدل 400.
    if (typeof audioFile === 'string' || typeof audioFile.arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'حقل الصوت ليس ملفاً' }, { status: 400 })
    }

    if (audioFile.size === 0) {
      return NextResponse.json({ error: 'الملف الصوتي فارغ' }, { status: 400 })
    }

    if (audioFile.size > MAX_AUDIO_BYTES) {
      return NextResponse.json(
        { error: 'الملف الصوتي أكبر من الحد المسموح' },
        { status: 413 }
      )
    }

    // النوع يأتي من العميل فلا يُوثق به وحده، لكنه يردّ المدخلات الواضحة الخطأ.
    if (audioFile.type && !audioFile.type.startsWith(ALLOWED_AUDIO_PREFIX)) {
      return NextResponse.json({ error: 'نوع الملف غير مدعوم' }, { status: 415 })
    }

    // 1. رفع الملف الصوتي
    const uploadForm = new FormData()
    uploadForm.append('file', audioFile, audioFile.name || 'recording.webm')

    const uploadRes = await fetch(`${SONIOX_API}/files`, {
      method: 'POST',
      headers,
      body: uploadForm,
    })
    if (!uploadRes.ok) {
      const err = await uploadRes.text()
      throw new Error(`File upload failed: ${err}`)
    }
    const uploadData = await uploadRes.json() as { id: string }
    fileId = uploadData.id

    // 2. إنشاء مهمة التحويل
    const txRes = await fetch(`${SONIOX_API}/transcriptions`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_id: fileId,
        model: MODEL,
        // لغة المتكلم (رسائل العمال الهنود مثلاً): تلميح إضافي، والعربية تبقى دائماً
        language_hints: (() => {
          const lang = formData.get('lang')
          return typeof lang === 'string' && ['hi', 'en', 'ur', 'bn'].includes(lang) ? [lang, 'ar'] : ['ar']
        })(),
        context: workshopSpeechContext,
      }),
    })
    if (!txRes.ok) {
      const err = await txRes.text()
      throw new Error(`Transcription create failed: ${err}`)
    }
    const txData = await txRes.json() as { id: string }
    const transcriptionId = txData.id

    // 3. انتظار اكتمال المهمة
    const deadline = Date.now() + MAX_WAIT_MS
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))

      const statusRes = await fetch(`${SONIOX_API}/transcriptions/${transcriptionId}`, { headers })
      if (!statusRes.ok) continue

      const statusData = await statusRes.json() as {
        status: string
        error_message?: string
      }

      if (statusData.status === 'completed') {
        const transcriptRes = await fetch(
          `${SONIOX_API}/transcriptions/${transcriptionId}/transcript`,
          { headers }
        )
        const transcriptData = await transcriptRes.json() as { text?: string }
        const text = (transcriptData.text || '').trim()
        // ملخص التصميم وسؤال المساعد الذكي: النص كما قيل، بلا تنسيق تعليمات الورشة.
        const purpose = formData.get('purpose')
        const transcript = purpose === 'design-summary' || purpose === 'assistant' || purpose === 'staff-message' ? text : formatWorkshopInstructions(text)
        return NextResponse.json({ text: transcript, success: true })
      }

      if (statusData.status === 'failed') {
        throw new Error(`Transcription failed: ${statusData.error_message || 'unknown'}`)
      }
    }

    throw new Error('Transcription timed out')

  } catch (error) {
    console.error('Soniox async transcription error:', error)
    return NextResponse.json(
      { error: 'Failed to transcribe audio', message: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    )
  } finally {
    // 4. حذف الملف من Soniox بعد الانتهاء
    if (fileId) {
      fetch(`${SONIOX_API}/files/${fileId}`, { method: 'DELETE', headers }).catch(() => {})
    }
  }
}
