'use client'

import { Sparkles } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { canUseAssistant } from '@/lib/assistant/chat'

/**
 * صفحة فقاعة المساعد على الجوال (android/assistantbubble يفتحها في WebView).
 * المساعد نفسه هو AssistantWidget من تخطيط لوحة التحكم: هنا يُفتح فورًا ويملأ الشاشة،
 * وتقرأ ?order= و ?conversation= (انظر رأس AssistantWidget). هذه الخلفية تظهر فقط لحظة التحميل
 * أو إن أغلق المدير النافذة من متصفح عادي.
 */
export default function AssistantBubblePage() {
  const { user } = useAuthStore()
  return (
    <main dir="rtl" className="flex min-h-[100dvh] flex-col items-center justify-center gap-3 bg-gradient-to-b from-[#183d32] to-[#0f2a22] px-6 text-center text-[#f1dcb2]">
      <Sparkles size={36} aria-hidden="true" />
      <h1 className="text-lg font-bold">مساعد ياسمين الشام</h1>
      <p className="text-sm text-white/70">
        {user && !canUseAssistant(user.role) ? 'المساعد متاح للمدير الأكبر فقط.' : 'اضغط زر المساعد لفتحه.'}
      </p>
    </main>
  )
}
