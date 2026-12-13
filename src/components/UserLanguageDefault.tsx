'use client'

import { useEffect } from 'react'
import { useAuthStore } from '@/store/authStore'
import { applyUserHindiDefaultOnce } from '@/hooks/useTranslation'

/** لغة افتراضية لحساب معيّن (هندي لأرمان)، مرة لكل جهاز، بأي صفحة من اللوحة. */
export default function UserLanguageDefault() {
  const userId = useAuthStore(state => state.user?.id)
  useEffect(() => { applyUserHindiDefaultOnce(userId) }, [userId])
  return null
}
