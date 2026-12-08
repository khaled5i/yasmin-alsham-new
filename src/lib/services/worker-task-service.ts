/**
 * بيانات «مهام العامل» في المتصفح: تعديلات طلباته + تعليم انتهاء التعديل (8 ديسمبر 2026).
 * الكتابة عبر الدالة worker_set_alteration_done فقط (سياسات alterations لا تسمح للعامل بالتحديث
 * لأن التعديلات بلا worker_id).
 */

import { supabase } from '@/lib/supabase'
import type { WorkerTaskAlteration } from '@/lib/worker-tasks'

export interface WorkerAlterationRow extends WorkerTaskAlteration {
  description?: string | null
  notes?: string | null
  order: {
    id: string
    worker_id: string | null
    status: string
    worker_completed_at: string | null
    deleted_at: string | null
  }
}

const LOOKBACK_DAYS = 120

export const workerTaskService = {
  /** كل تعديلات طلبات العامل في آخر 120 يوماً (غير الملغاة). */
  async getWorkerAlterations(workerId: string): Promise<{ data: WorkerAlterationRow[]; error: string | null }> {
    const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString()
    const { data, error } = await supabase
      .from('alterations')
      .select('id, alteration_number, alteration_type, created_at, status, worker_done_at, worker_done_late, worker_done_tracked, original_order_id, description, notes, order:orders!alterations_original_order_id_fkey!inner(id, worker_id, status, worker_completed_at, deleted_at)')
      .eq('order.worker_id', workerId)
      .neq('status', 'cancelled')
      .gte('created_at', since)
      .order('created_at', { ascending: true })
    if (error) {
      // قبل تطبيق الهجرة (أعمدة worker_done_* غير موجودة): الميزة تتوقف بصمت
      if (error.code !== '42703') console.error('❌ worker alterations:', error.message)
      return { data: [], error: error.message }
    }
    const rows = (data ?? []).map(row => ({
      ...(row as any),
      order: Array.isArray((row as any).order) ? (row as any).order[0] : (row as any).order,
    })) as WorkerAlterationRow[]
    return { data: rows, error: null }
  },

  /** «انتهى التعديل» (أو التراجع). late = عُلّم بعد أن ظهر دليل انتهائه. */
  async setAlterationDone(alterationId: string, done: boolean, late = false): Promise<{ doneAt: string | null; error: string | null }> {
    const { data, error } = await supabase.rpc('worker_set_alteration_done', {
      p_alteration_id: alterationId,
      p_done: done,
      p_late: late,
    })
    if (error) return { doneAt: null, error: error.message }
    return { doneAt: (data as string | null) ?? null, error: null }
  },
}
