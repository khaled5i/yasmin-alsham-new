-- سلة المحذوفات — تصحيح طلب المالك (2026-12-07)
--
-- 1) الحذف اليدوي: أي طلب ينتقل لسلة المحذوفات دون شروط (فقط صلاحية orders.delete).
-- 2) الحذف التلقائي: طلبات «الحجز المسبق» فقط — إذا فات موعد تسليم الزبونة
--    ولم يُشتغل عليها (لا خياط ولا قصاص ولا تعديلات) تنتقل للسلة تلقائياً كل ليلة.
--
-- يعتمد على 20261207091350_orders_trash.sql (عمود deleted_at).

-- ----------------------------------------------------------------------------
-- 1) نقل يدوي لأي طلب
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trash_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.staff_can('orders.delete') THEN
    RAISE EXCEPTION 'ليس لديك صلاحية حذف الطلبات' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = p_order_id) THEN
    RAISE EXCEPTION 'الطلب غير موجود' USING ERRCODE = 'P0002';
  END IF;

  SELECT u.full_name INTO v_name FROM public.users u WHERE u.id = auth.uid();

  UPDATE public.orders
     SET deleted_at = now(),
         deleted_by = auth.uid(),
         deleted_by_name = v_name
   WHERE id = p_order_id
     AND deleted_at IS NULL;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.trash_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trash_order(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2) الحذف التلقائي لطلبات الحجز المسبق المنتهية
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_trash_expired_prebookings()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_count integer;
BEGIN
  UPDATE public.orders o
     SET deleted_at = now(),
         deleted_by = NULL,
         deleted_by_name = 'حذف تلقائي — حجز مسبق فات موعده'
   WHERE o.deleted_at IS NULL
     AND o.is_pre_booking IS TRUE
     AND o.status NOT IN ('completed', 'delivered', 'cancelled')
     -- التاريخ الحقيقي للزبون؛ القديمة بلا customer_due_date: due_date + يومين
     AND coalesce(o.customer_due_date, o.due_date + 2) < v_today
     AND o.worker_id IS NULL
     AND o.cutter_id IS NULL
     AND NOT coalesce(o.has_alterations, false)
     AND coalesce(o.alteration_count, 0) = 0
     AND coalesce(o.second_proof_alteration_count, 0) = 0
     AND NOT EXISTS (SELECT 1 FROM public.alterations a WHERE a.original_order_id = o.id);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- لا يستدعيها إلا المجدول (postgres)
REVOKE ALL ON FUNCTION public.auto_trash_expired_prebookings() FROM PUBLIC, anon, authenticated;

-- كل ليلة 00:05 بتوقيت الرياض (21:05 UTC)
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'orders-auto-trash-prebookings';
  PERFORM cron.schedule(
    'orders-auto-trash-prebookings',
    '5 21 * * *',
    'select public.auto_trash_expired_prebookings()'
  );
END;
$$;
