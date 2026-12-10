'use client'

/** أيقونة «الرسائل» في رأس لوحة التحكم، بعدد غير المقروء (من MessagesNotifier، بلا طلب إضافي). */
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { MessageCircle } from 'lucide-react'
import { useTranslation } from '@/hooks/useTranslation'
import { currentStaffUnread, STAFF_UNREAD_EVENT } from '@/lib/staff-messages/client'

export default function MessagesHeaderLink({ compact = false }: { compact?: boolean }) {
  const { tr } = useTranslation()
  const [count, setCount] = useState(0)

  useEffect(() => {
    setCount(currentStaffUnread())
    const onCount = (event: Event) => setCount(Number((event as CustomEvent<number>).detail) || 0)
    window.addEventListener(STAFF_UNREAD_EVENT, onCount)
    return () => window.removeEventListener(STAFF_UNREAD_EVENT, onCount)
  }, [])

  // -1 = نظام الرسائل غير مفعّل بعد على القاعدة
  if (count < 0) return null

  return (
    <Link
      href="/dashboard/messages/"
      className={`relative flex-shrink-0 text-gray-600 transition-colors duration-300 hover:text-pink-600 ${compact ? 'p-1.5' : 'p-2'}`}
      title={tr('الرسائل', 'Messages', 'संदेश')}
    >
      <MessageCircle className={compact ? 'h-4 w-4 sm:h-5 sm:w-5' : 'h-5 w-5'} />
      {count > 0 && (
        <span className={`absolute -right-0.5 -top-0.5 flex items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white ${compact ? 'h-[16px] min-w-[16px] border border-white' : 'h-[18px] min-w-[18px] border-2 border-white'}`}>
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  )
}
