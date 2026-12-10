'use client'

/**
 * رسالة التعريف بنظام أسئلة الجودة — للمختبِر (مدير الورشة) فوق قائمة الطلبات، مرة واحدة لكل شخص.
 * المرحلة 5 من docs/quality-supervisor/PLAN.md. السؤال نفسه لا يظهر هنا: يظهر ملء الشاشة في كل
 * صفحات اللوحة (QualityQuestionOverlay) حتى يجيب صاحب الاختبار.
 */
import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, HelpCircle } from 'lucide-react'
import { useTranslation } from '@/hooks/useTranslation'
import { qualityCasesService } from '@/lib/services/quality-cases-service'

export default function QualityCasesCard({ className = '' }: { className?: string }) {
  const { tr, isArabic } = useTranslation()
  const [introPending, setIntroPending] = useState(false)

  const load = useCallback(async () => {
    const result = await qualityCasesService.getMine()
    setIntroPending(result.intro_pending)
  }, [])

  useEffect(() => { void load() }, [load])

  if (!introPending) return null

  const acknowledgeIntro = async () => {
    setIntroPending(false)
    await qualityCasesService.ackIntro()
  }

  return (
    <section dir={isArabic ? 'rtl' : 'ltr'} className={className}>
      <div className="rounded-2xl border-2 border-sky-300 bg-sky-50 p-4 shadow-sm">
        <p className="flex items-center gap-2 text-base font-black text-slate-900">
          <HelpCircle className="h-5 w-5 text-sky-700" />
          {tr('نظام أسئلة الجودة', 'Quality questions')}
        </p>
        <p className="mt-2 text-sm font-semibold leading-7 text-slate-800">
          {tr(
            'من اليوم النظام يراجع كل طلب تلقائياً. أي تعديل يسجّله الاستقبال بعد اختبار ناجح يوصلك عنه سؤال هنا، ولازم تجاوب عليه.',
            'From today the system reviews every order automatically. Any alteration reception records after a passed test will reach you here as a question, and you must answer it.',
          )}
        </p>
        <button
          type="button"
          onClick={() => void acknowledgeIntro()}
          className="mt-3 flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-black text-white transition hover:bg-sky-800"
        >
          <CheckCircle2 className="h-4 w-4" />
          {tr('فهمت', 'Understood')}
        </button>
      </div>
    </section>
  )
}
