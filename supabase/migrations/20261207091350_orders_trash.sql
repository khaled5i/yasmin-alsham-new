-- سلة محذوفات الطلبات (2026-12-07)
--
-- أي حذف لطلب من أي صفحة يُنقل الطلب إلى «سلة المحذوفات» بدل مسحه من القاعدة،
-- والحذف من داخل السلة هو الحذف النهائي.
-- الطلب الجاري (بانتظار / قيد التنفيذ) لا يُنقل للسلة إلا إذا فات موعد تسليمه
-- ولم يُشتغل عليه (لا خياط ولا قصاص ولا تعديلات). المكتمل والمسلَّم والملغي يُنقل مباشرة.
-- في السلة:
--   • يختفي من كل قوائم الطلبات والبحث والتقويم (الكود يفلتر deleted_at IS NULL)
--   • يبقى في الجدول بكل بياناته ودفعاته، فلا يتأثر الدخل ولا الصندوق
--     (العربون المقبوض مال حقيقي دخل المحل)
--   • يظهر فقط في صفحة سلة المحذوفات، ويمكن استرجاعه
--
-- النقل والاسترجاع عبر دالتين SECURITY DEFINER تتحقق من الصلاحية والشروط
-- في القاعدة نفسها، فلا يكفي تعديل الواجهة لتجاوز الشروط.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deleted_by_name text;

COMMENT ON COLUMN public.orders.deleted_at IS
  'وقت نقل الطلب إلى سلة المحذوفات؛ NULL = طلب ظاهر. الطلب المحذوف يبقى في القاعدة للحسابات.';

CREATE INDEX IF NOT EXISTS idx_orders_deleted_at
  ON public.orders (deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

-- ----------------------------------------------------------------------------
-- نقل طلب إلى سلة المحذوفات
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trash_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_due date;
  v_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.staff_can('orders.delete') THEN
    RAISE EXCEPTION 'ليس لديك صلاحية حذف الطلبات' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الطلب غير موجود' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;

  -- المكتمل والمسلَّم والملغي يُنقل للسلة دون شروط
  IF v_order.status IN ('completed', 'delivered', 'cancelled') THEN
    SELECT u.full_name INTO v_name FROM public.users u WHERE u.id = auth.uid();
    UPDATE public.orders
       SET deleted_at = now(), deleted_by = auth.uid(), deleted_by_name = v_name
     WHERE id = p_order_id;
    RETURN jsonb_build_object('ok', true);
  END IF;

  -- الطلب الجاري: فقط إذا فات موعده ولم يُشتغل عليه
  -- التاريخ الحقيقي للزبون؛ الطلبات القديمة بلا customer_due_date: due_date + يومين (DUE_DATE_BACKDATE_DAYS)
  v_due := coalesce(v_order.customer_due_date, v_order.due_date + 2);
  IF v_due IS NULL OR v_due >= v_today THEN
    RAISE EXCEPTION 'لا يمكن الحذف قبل مرور موعد التسليم';
  END IF;

  IF v_order.worker_id IS NOT NULL THEN
    RAISE EXCEPTION 'الطلب مسند لخياط';
  END IF;

  IF v_order.cutter_id IS NOT NULL THEN
    RAISE EXCEPTION 'الطلب مسند لقصاص';
  END IF;

  IF coalesce(v_order.has_alterations, false)
     OR coalesce(v_order.alteration_count, 0) > 0
     OR coalesce(v_order.second_proof_alteration_count, 0) > 0
     OR EXISTS (SELECT 1 FROM public.alterations a WHERE a.original_order_id = v_order.id) THEN
    RAISE EXCEPTION 'على الطلب تعديلات';
  END IF;

  SELECT u.full_name INTO v_name FROM public.users u WHERE u.id = auth.uid();

  UPDATE public.orders
     SET deleted_at = now(),
         deleted_by = auth.uid(),
         deleted_by_name = v_name
   WHERE id = p_order_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- استرجاع طلب من سلة المحذوفات
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restore_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.staff_can('orders.delete') THEN
    RAISE EXCEPTION 'ليس لديك صلاحية استرجاع الطلبات' USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
     SET deleted_at = NULL,
         deleted_by = NULL,
         deleted_by_name = NULL
   WHERE id = p_order_id
     AND deleted_at IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'الطلب غير موجود في سلة المحذوفات' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.trash_order(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trash_order(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_order(uuid) TO authenticated;
