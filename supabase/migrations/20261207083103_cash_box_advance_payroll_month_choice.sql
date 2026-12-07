-- حماية من تسجيل السلفة على الشهر الغلط (2026-12-07)
--
-- المشكلة: سلفة من الصندوق أول الشهر تنحسب دائمًا على الشهر الحالي، حتى لو راتب الشهر الماضي
-- ما انسدّ كامل، فيطلع الشهر الماضي «له» والشهر الحالي «عليه».
--
-- 1) get_tailoring_previous_month_balance: متبقي راتب الشهر الماضي لعامل (لمن يقدر يسحب من الصندوق).
-- 2) withdraw_cash_box_worker_advance: معامل اختياري p_payroll_month (أول يوم بالشهر) = الشهر الحالي
--    أو الشهر الماضي فقط. على الشهر الماضي تُسجَّل الدفعة بتاريخ آخر يوم فيه، وتبقى الملاحظة بتاريخ اليوم
--    الحقيقي. بدونه (الواجهة القديمة) يبقى السلوك كما كان: الشهر الحالي.
--    السحب من الصندوق نفسه يبقى بتاريخ اليوم.

CREATE OR REPLACE FUNCTION public.get_tailoring_previous_month_balance(p_worker_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
  v_prev DATE := (date_trunc('month', v_today) - INTERVAL '1 month')::DATE;
  v_row public.worker_payroll_months%ROWTYPE;
BEGIN
  IF NOT private.cash_box_user_is_authorized(TRUE)
     AND NOT EXISTS (SELECT 1 FROM public.users WHERE id=auth.uid() AND role='admin' AND is_active) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.worker_payroll_months
  WHERE branch='tailoring' AND worker_id=p_worker_id::TEXT
    AND payroll_year=EXTRACT(YEAR FROM v_prev)::INTEGER
    AND payroll_month=EXTRACT(MONTH FROM v_prev)::INTEGER;

  RETURN jsonb_build_object(
    'year', EXTRACT(YEAR FROM v_prev)::INTEGER,
    'month', EXTRACT(MONTH FROM v_prev)::INTEGER,
    'exists', FOUND,
    'remaining_due', COALESCE(v_row.remaining_due, 0),
    'net_due', COALESCE(v_row.net_due, 0),
    'total_paid', COALESCE(v_row.total_paid, 0),
    'is_locked', COALESCE(v_row.is_locked, FALSE)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_tailoring_previous_month_balance(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tailoring_previous_month_balance(uuid) TO authenticated, service_role;

DROP FUNCTION public.withdraw_cash_box_worker_advance(uuid, numeric, uuid, text);

CREATE FUNCTION public.withdraw_cash_box_worker_advance(
  p_worker_id uuid,
  p_amount numeric,
  p_request_id uuid,
  p_note text DEFAULT NULL,
  p_payroll_month date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_amount NUMERIC(12, 2) := ROUND(COALESCE(p_amount, 0), 2);
  v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_reference TEXT := 'CBA-' || p_request_id::TEXT;
  v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
  v_current DATE := date_trunc('month', v_today)::DATE;
  v_target DATE := COALESCE(date_trunc('month', p_payroll_month)::DATE, v_current);
  v_op_date DATE;
  v_year INTEGER;
  v_month_no INTEGER;
  v_worker_name TEXT;
  v_reason TEXT;
  v_payroll_note TEXT;
  v_existing public.worker_payroll_operations%ROWTYPE;
  v_withdrawal RECORD;
  v_saved public.cash_box_withdrawals%ROWTYPE;
  v_month public.worker_payroll_months%ROWTYPE;
  v_result JSONB;
BEGIN
  IF NOT private.cash_box_user_is_authorized(TRUE) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لإجراء سحب من الصندوق' USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NULL OR p_worker_id IS NULL THEN
    RAISE EXCEPTION 'اختر العامل وأعد المحاولة' USING ERRCODE = '22023';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'قيمة السلفة يجب أن تكون أكبر من صفر' USING ERRCODE = '22023';
  END IF;
  IF v_target <> v_current AND v_target <> (v_current - INTERVAL '1 month')::DATE THEN
    RAISE EXCEPTION 'السلفة تنحسب على الشهر الحالي أو الشهر الماضي فقط' USING ERRCODE = '22023';
  END IF;

  v_year := EXTRACT(YEAR FROM v_target)::INTEGER;
  v_month_no := EXTRACT(MONTH FROM v_target)::INTEGER;
  -- الشهر الحالي: تاريخ اليوم. الشهر الماضي: آخر يوم فيه (شرط تاريخ العملية داخل الشهر).
  v_op_date := CASE WHEN v_target = v_current THEN v_today
                    ELSE (v_current - INTERVAL '1 day')::DATE END;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('cash-box-advance:' || p_request_id::TEXT, 0)
  );

  -- إعادة المحاولة بنفس الطلب: نعيد النتيجة المحفوظة بدل سحب جديد
  SELECT * INTO v_existing
  FROM public.worker_payroll_operations
  WHERE reference = v_reference
  LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_saved
    FROM public.cash_box_withdrawals
    WHERE id = NULLIF(v_existing.metadata->>'cash_box_withdrawal_id', '')::UUID;

    RETURN jsonb_build_object(
      'withdrawal_id', v_saved.id,
      'reason', v_saved.reason,
      'balance_before', v_saved.balance_before,
      'balance_after', private.calculate_cash_box_balance('tailoring', NULL),
      'created_at', v_saved.created_at,
      'created_by_name', v_saved.created_by_name,
      'worker_name', v_existing.worker_name,
      'operation_id', v_existing.id,
      'payroll_year', v_existing.payroll_year,
      'payroll_month', v_existing.payroll_month
    );
  END IF;

  SELECT u.full_name INTO v_worker_name
  FROM public.workers AS w
  JOIN public.users AS u ON u.id = w.user_id
  WHERE w.id = p_worker_id;

  IF NOT FOUND OR NULLIF(btrim(v_worker_name), '') IS NULL THEN
    RAISE EXCEPTION 'العامل غير موجود' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.worker_payroll_months
    WHERE branch='tailoring' AND worker_id=p_worker_id::TEXT
      AND payroll_year=v_year AND payroll_month=v_month_no AND is_locked
  ) THEN
    RAISE EXCEPTION 'رواتب هذا الشهر مقفلة؛ افتحها أولًا من صفحة الرواتب' USING ERRCODE = '22023';
  END IF;

  v_reason := LEFT(
    'سلفة للعامل ' || v_worker_name || COALESCE(' — ' || v_note, ''),
    500
  );
  v_payroll_note := 'سحب من الصندوق بتاريخ ' || to_char(v_today, 'YYYY-MM-DD')
    || CASE WHEN v_target <> v_current THEN ' (محسوبة على راتب الشهر الماضي)' ELSE '' END
    || COALESCE(' — ' || v_note, '');

  -- 1) السحب النقدي (يتحقق من الرصيد ويقفل الصندوق)
  SELECT * INTO v_withdrawal
  FROM public.withdraw_from_cash_box('tailoring', v_amount, v_reason);

  -- 2) دفعة الراتب على الشهر المختار، بلا حد أعلى بالمتبقي
  PERFORM public.assert_worker_payroll_operation_period(v_year, v_month_no, v_op_date);
  v_month := private.ensure_tailoring_payroll_month(
    p_worker_id::TEXT, v_worker_name, v_year, v_month_no
  );
  v_result := private.insert_tailoring_payroll_cash_payment(
    v_month.id, v_op_date, v_amount, v_reference, v_payroll_note,
    jsonb_build_object(
      'source', 'cash_box_advance',
      'cash_box_withdrawal_id', v_withdrawal.withdrawal_id,
      'withdrawn_on', v_today
    )
  );

  RETURN jsonb_build_object(
    'withdrawal_id', v_withdrawal.withdrawal_id,
    'reason', v_reason,
    'balance_before', v_withdrawal.balance_before,
    'balance_after', v_withdrawal.balance_after,
    'created_at', v_withdrawal.created_at,
    'created_by_name', v_withdrawal.created_by_name,
    'worker_name', v_worker_name,
    'operation_id', v_result->'operation'->>'id',
    'payroll_year', v_year,
    'payroll_month', v_month_no
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.withdraw_cash_box_worker_advance(uuid, numeric, uuid, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_cash_box_worker_advance(uuid, numeric, uuid, text, date) TO authenticated, service_role;
