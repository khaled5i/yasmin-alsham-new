/**
 * «مين أنت؟» لأجهزة حساب المدير الأكبر — ما يشترك فيه المتصفح والخادم.
 *
 * طلب المالك (10 ديسمبر 2026): حساب المدير الأكبر مفتوح على أجهزة كثيرة. كل جهاز داخل بحساب admin
 * (غير تابلت الورشة وإيبادات الاستقبال) يُسأل «مين أنت؟» مرتين بيومين مختلفين؛ تطابقت الإجابتان
 * ⇒ الجهاز لصاحبها، وكل دخول بحساب admin عليه يتحوّل تلقائياً لحساب صاحبه.
 *
 * الخيارات بترتيب المالك. المعرّفات حسابات حقيقية في public.users (تحقق 10 ديسمبر 2026).
 * الهجرة: supabase/migrations/20261210135429_admin_device_identity.sql
 */

export interface AdminIdentityOption {
  id: string
  name: string
}

export const ADMIN_IDENTITY_OPTIONS: readonly AdminIdentityOption[] = [
  { id: 'a2d946e6-4a2d-4489-8cfb-6cd4fae5beb2', name: 'وليد' },
  { id: '6a4ef63b-f096-4e9c-a370-9bda0bc02cba', name: 'عبد الرحمن' },
  { id: 'b51042b5-a283-4a24-9a26-359a6ca4f885', name: 'المشغل النسائي' },
  { id: '40622c32-36ab-49d7-8d74-cbceacbfc985', name: 'المدير ابو خالد' },
  { id: 'bca74aa1-b39a-4a55-bfcf-764fdd102c09', name: 'خالد' },
]

export function adminIdentityOptionName(userId: string | null | undefined): string | null {
  return ADMIN_IDENTITY_OPTIONS.find(option => option.id === userId)?.name ?? null
}

/** مفتاح الجهاز في localStorage (عشوائي، 43 حرفاً). الخادم يحفظ بصمته فقط. */
export const ADMIN_DEVICE_STORAGE_KEY = 'yasmin-admin-device-v1'
