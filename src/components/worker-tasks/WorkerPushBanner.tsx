'use client'

import { useCallback, useEffect, useState } from 'react'
import { Bell, BellOff, BellRing, CheckCircle2, Lock, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import type { DashboardLanguage } from '@/hooks/useTranslation'
import { isWorkshopSharedDevice } from '@/lib/workshop-device-client'
import {
  enableWorkerPush,
  getWorkerPushState,
  refreshWorkerPushSubscription,
  sendWorkerPushTest,
  type WorkerPushState,
} from '@/lib/worker-push-client'

type Copy = Record<'ar' | 'en' | 'hi', string>
const pick = (language: DashboardLanguage, copy: Copy) => copy[language]

const TEXT = {
  offTitle: {
    hi: 'मोबाइल पर रिमाइंडर चालू करें',
    ar: 'فعّل تنبيهات الجوال',
    en: 'Turn on phone reminders',
  },
  offBody: {
    hi: 'दूसरे प्रूफ़ और बदलाव के रिमाइंडर आपके फ़ोन पर आएँगे। नीचे बटन दबाएँ, फिर “Allow / अनुमति दें” चुनें।',
    ar: 'رح توصلك تذكيرات البروفا الثانية والتعديلات على جوالك. اضغط الزر وبعدين اختر «سماح».',
    en: 'Second-proof and alteration reminders will reach your phone. Tap the button, then choose “Allow”.',
  },
  enable: { hi: 'रिमाइंडर चालू करें', ar: 'تفعيل التنبيهات', en: 'Turn on reminders' },
  deniedTitle: {
    hi: 'आपने रिमाइंडर बंद (Block) कर दिए हैं',
    ar: 'التنبيهات مرفوضة على هذا الجوال',
    en: 'Reminders are blocked on this phone',
  },
  deniedBody: {
    hi: 'Chrome अब अपने आप दोबारा नहीं पूछेगा। ऐसे चालू करें:',
    ar: 'كروم ما رح يسأل مرة ثانية لحاله. فعّلها هيك:',
    en: 'Chrome will not ask again by itself. Turn them on like this:',
  },
  step1: {
    hi: 'ऊपर पता (address) के पास 🔒 या ⓘ निशान दबाएँ',
    ar: 'اضغط علامة القفل 🔒 أو ⓘ جنب عنوان الموقع فوق',
    en: 'Tap the 🔒 or ⓘ icon next to the site address at the top',
  },
  step2: {
    hi: '“Permissions / अनुमतियाँ” फिर “Notifications / सूचनाएँ” दबाएँ',
    ar: 'اضغط «الأذونات» ثم «الإشعارات»',
    en: 'Tap “Permissions”, then “Notifications”',
  },
  step3: {
    hi: '“Allow / अनुमति दें” चुनें और यहाँ वापस आकर नीचे बटन दबाएँ',
    ar: 'اختر «سماح» وارجع هون واضغط الزر تحت',
    en: 'Choose “Allow”, come back here and tap the button below',
  },
  checkAgain: { hi: 'मैंने चालू कर दिया — फिर से जाँचें', ar: 'فعّلتها — افحص مرة ثانية', en: 'I turned it on — check again' },
  onLabel: { hi: 'मोबाइल रिमाइंडर चालू हैं ✓', ar: 'تنبيهات الجوال مفعّلة ✓', en: 'Phone reminders are on ✓' },
  test: { hi: 'टेस्ट भेजें', ar: 'إرسال تجربة', en: 'Send test' },
  testSent: { hi: 'टेस्ट रिमाइंडर भेज दिया', ar: 'انبعت تنبيه تجريبي', en: 'Test reminder sent' },
  failed: { hi: 'चालू नहीं हो सका, फिर से कोशिश करें', ar: 'ما زبط التفعيل، جرّب مرة ثانية', en: 'Could not turn on, try again' },
  unsupported: {
    hi: 'इस ब्राउज़र में रिमाइंडर नहीं चलते। सिस्टम को फ़ोन के Chrome में खोलें।',
    ar: 'هالمتصفح ما بيدعم التنبيهات. افتح النظام من Chrome على الجوال.',
    en: 'This browser does not support reminders. Open the system in Chrome on your phone.',
  },
} satisfies Record<string, Copy>

/**
 * بطاقة تفعيل إشعارات الجوال للعامل. تبقى ظاهرة بلون واضح ما دامت التنبيهات غير مفعّلة،
 * ومع الرفض تشرح خطوات إعادة السماح لأن المتصفح لا يعيد السؤال بنفسه.
 */
export default function WorkerPushBanner({ language, compact = false }: { language: DashboardLanguage; compact?: boolean }) {
  const [state, setState] = useState<WorkerPushState | null>(null)
  const [busy, setBusy] = useState(false)

  const check = useCallback(async () => {
    // تابلت الورشة المشترك («مين أنت؟»): لا اشتراك بإشعارات على جهاز يتبدّل صاحبه، ولا إعادة ربط
    // الاشتراك بمن دخل الآن. state يبقى null فلا يُعرض شيء.
    if (isWorkshopSharedDevice()) return
    const next = await getWorkerPushState().catch(() => 'unsupported' as const)
    setState(next)
    if (next === 'on') void refreshWorkerPushSubscription()
  }, [])

  useEffect(() => {
    void check()
    // بعد الرجوع من إعدادات Chrome
    const onVisible = () => { if (document.visibilityState === 'visible') void check() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [check])

  const enable = async () => {
    setBusy(true)
    try {
      const next = await enableWorkerPush()
      setState(next)
      if (next === 'on') {
        await sendWorkerPushTest().catch(() => undefined)
        toast.success(pick(language, TEXT.testSent))
      }
    } catch {
      toast.error(pick(language, TEXT.failed))
    } finally {
      setBusy(false)
    }
  }

  const test = async () => {
    setBusy(true)
    try {
      await sendWorkerPushTest()
      toast.success(pick(language, TEXT.testSent))
    } catch {
      toast.error(pick(language, TEXT.failed))
      void check()
    } finally {
      setBusy(false)
    }
  }

  const dir = language === 'ar' ? 'rtl' : 'ltr'
  // المفاتيح غير مضبوطة على الخادم بعد: لا شيء يُعرض للعامل
  if (state === null || state === 'not-configured') return null

  if (state === 'on') {
    if (compact) return null
    return (
      <div dir={dir} className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
        <span className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-4 w-4" />{pick(language, TEXT.onLabel)}</span>
        <button type="button" onClick={test} disabled={busy} className="rounded-lg border border-emerald-300 bg-white px-3 py-1 text-xs font-bold text-emerald-700 disabled:opacity-50">
          {pick(language, TEXT.test)}
        </button>
      </div>
    )
  }

  if (state === 'unsupported' || state === 'ios-needs-install') {
    return (
      <div dir={dir} className="mb-4 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
        <BellOff className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{pick(language, TEXT.unsupported)}</span>
      </div>
    )
  }

  if (state === 'denied') {
    return (
      <div dir={dir} className="mb-4 rounded-2xl border-2 border-red-300 bg-red-50 p-4 text-red-900">
        <p className="flex items-center gap-2 text-base font-black"><BellOff className="h-5 w-5" />{pick(language, TEXT.deniedTitle)}</p>
        <p className="mt-2 text-sm font-semibold">{pick(language, TEXT.deniedBody)}</p>
        <ol className="mt-2 space-y-1.5 text-sm">
          <li className="flex gap-2"><span className="font-black">1.</span><span className="flex items-center gap-1"><Lock className="h-3.5 w-3.5" />{pick(language, TEXT.step1)}</span></li>
          <li className="flex gap-2"><span className="font-black">2.</span><span>{pick(language, TEXT.step2)}</span></li>
          <li className="flex gap-2"><span className="font-black">3.</span><span>{pick(language, TEXT.step3)}</span></li>
        </ol>
        <button type="button" onClick={() => void check()} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-3 text-base font-bold text-white hover:bg-red-700">
          <RefreshCw className="h-4 w-4" />{pick(language, TEXT.checkAgain)}
        </button>
      </div>
    )
  }

  // off: لم يُسأل بعد أو أُغلق السؤال بلا اختيار — يمكن السؤال مجدداً
  return (
    <div dir={dir} className="mb-4 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 text-amber-900">
      <p className="flex items-center gap-2 text-base font-black"><BellRing className="h-5 w-5" />{pick(language, TEXT.offTitle)}</p>
      <p className="mt-1.5 text-sm">{pick(language, TEXT.offBody)}</p>
      <button type="button" onClick={enable} disabled={busy} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-base font-bold text-white hover:bg-amber-600 disabled:opacity-50">
        <Bell className="h-5 w-5" />{pick(language, TEXT.enable)}
      </button>
    </div>
  )
}
