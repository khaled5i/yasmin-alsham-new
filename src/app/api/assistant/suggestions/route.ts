import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { canUseAssistant } from '@/lib/assistant/chat'
import { riyadhNow } from '@/lib/assistant/daily-report'
import {
  alterationSuggestions, orderSuggestions, pageSuggestions,
  type AlterationRowForSuggestions, type OrderRowForSuggestions,
} from '@/lib/assistant/suggestions'

/**
 * اقتراحات «جرّب تسأل» للمحادثة الجديدة عندما يكون طلب أو تعديل مفتوحًا أمام المدير:
 * تقرأ صف الطلب/التعديل وتبني الأسئلة من حالته الحقيقية (بلا Opus، فتعمل والكمبيوتر مطفأ).
 * بلا طلب ولا تعديل يحسب المتصفح اقتراحات الصفحة بنفسه (pageSuggestions) ولا يستدعي هذا المسار.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const cleanNumber = (value: string | null) => (value && /^[\w-]{1,20}$/.test(value.trim()) ? value.trim().replace(/^#/, '') : null)

async function tailorName(db: SupabaseClient, workerId: string | null | undefined): Promise<string | null> {
  if (!workerId) return null
  const { data: worker } = await db.from('workers').select('user_id').eq('id', workerId).maybeSingle()
  if (!worker?.user_id) return null
  const { data: user } = await db.from('users').select('full_name').eq('id', worker.user_id).maybeSingle()
  const name = typeof user?.full_name === 'string' ? user.full_name.trim() : ''
  return name ? name.split(/\s+/)[0] : null
}

export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)

  const params = request.nextUrl.searchParams
  const orderNumber = cleanNumber(params.get('order'))
  const alterationNumber = cleanNumber(params.get('alteration'))
  const path = params.get('path')
  const today = riyadhNow().date

  try {
    // التعديل أدق من الطلب: صفحة التعديل تسجّل الاثنين (التعديل + طلبه الأصلي).
    if (alterationNumber) {
      const { data, error } = await db.from('alterations')
        .select('alteration_number, client_name, status, remaining_amount, alteration_due_date, error_type, worker_id')
        .eq('alteration_number', alterationNumber).maybeSingle()
      if (error) throw new Error(error.message)
      if (data) {
        const row = data as AlterationRowForSuggestions
        return reply(alterationSuggestions(row, today, await tailorName(db, row.worker_id), orderNumber))
      }
    }
    if (orderNumber) {
      const { data, error } = await db.from('orders')
        .select('order_number, client_name, status, remaining_amount, due_date, customer_due_date, proof_delivery_date, has_second_proof, second_proof_date, second_proof_completed, is_urgent, alteration_count, worker_id, cutter_id, cut_at')
        .eq('order_number', orderNumber).maybeSingle()
      if (error) throw new Error(error.message)
      if (data) {
        const row = data as OrderRowForSuggestions
        return reply(orderSuggestions(row, today, await tailorName(db, row.worker_id)))
      }
    }
  } catch (error) {
    console.error('assistant suggestions:', (error as Error).message)
  }
  return reply({ focus: null, suggestions: pageSuggestions(path) })
}
