'use client'

/**
 * «الرسائل» — المراسلة الداخلية بين كل حسابات الموقع (المدير الأكبر، المدراء، الورشة، الخياطين…)،
 * ورسائل المساعد الذكي التي يرسلها بطلب المالك. الهجرة: 20261210160000_staff_messages.
 */
import { Suspense } from 'react'
import { Loader2 } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import MessagesApp from '@/components/messages/MessagesApp'

export default function MessagesPage() {
  const { user } = useAuthStore()
  if (!user) return null
  if (user.role !== 'admin' && user.role !== 'worker') return null
  return (
    <Suspense fallback={<div className="flex h-[100dvh] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-pink-400" /></div>}>
      <MessagesApp />
    </Suspense>
  )
}
