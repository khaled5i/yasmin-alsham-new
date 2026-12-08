'use client'

import { Languages } from 'lucide-react'
import type { DashboardLanguage } from '@/hooks/useTranslation'

const OPTIONS: Array<{ value: DashboardLanguage; label: string; title: string }> = [
  { value: 'hi', label: 'हिंदी', title: 'हिंदी' },
  { value: 'ar', label: 'عربي', title: 'العربية' },
  { value: 'en', label: 'EN', title: 'English' },
]

/** اختيار لغة صفحات العامل: هندي / عربي / إنجليزي. */
export default function WorkerLanguageSwitcher({
  language,
  onChange,
}: {
  language: DashboardLanguage
  onChange: (language: DashboardLanguage) => void
}) {
  return (
    <div className="flex items-center gap-1 rounded-lg bg-gray-100 p-1" dir="ltr" role="group" aria-label="Language / भाषा / اللغة">
      <Languages className="mx-1 h-4 w-4 text-gray-500" aria-hidden />
      {OPTIONS.map(option => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          title={option.title}
          aria-pressed={language === option.value}
          className={`rounded-md px-2 py-1 text-xs font-bold transition-colors sm:text-sm ${
            language === option.value ? 'bg-white text-pink-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
