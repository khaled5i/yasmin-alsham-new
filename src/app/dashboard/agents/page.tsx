'use client'

/**
 * «مساعد ياسمين الشام» — لوحة نظام الوكلاء (للمدير الأكبر فقط، صلاحية assistant.agents).
 * وكلاء متخصصون (الثابتون + ما يضيفه المالك) يراجعون أقسام المحل كل صباح، ومدير يتحقق من ملاحظاتهم ويكتب التقرير.
 * لكل وكيل موديله (Claude / Codex / Gemini) ومستوى تفكيره وبديله، ومحادثته مع المالك، واستهلاكه.
 * التشغيل نفسه على جسر كمبيوتر المالك (scripts/ai-bridge/agents-runner.mjs)؛ هذه الصفحة تقرأ النتائج وتضبط الإعدادات فقط.
 *
 * هذا الملف يتحقق من الصلاحية فقط؛ الواجهة كلها في dashboard.tsx.
 */
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/store/authStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { AGENTS_PERMISSION } from '@/lib/agents/types'
import { AgentsDashboard } from './dashboard'

export default function AgentsPage() {
  const router = useRouter()
  const { user, isLoading: authLoading } = useAuthStore()
  const { can, isLoading: permissionsLoading } = useWorkerPermissions()
  const isLoading = authLoading || permissionsLoading
  const allowed = !!user && can(AGENTS_PERMISSION)

  useEffect(() => {
    if (!isLoading && !user) router.replace('/login')
    else if (!isLoading && !allowed) router.replace('/dashboard')
  }, [user, isLoading, allowed, router])

  if (isLoading || !allowed) return <div className="p-12 text-center text-gray-500">جاري التحقق من الصلاحية…</div>
  return <AgentsDashboard />
}
