-- ============================================================================
-- رصيد التسليم: 100 ريال على مشتريات 600 ريال وفوق، صالح 3 شهور
-- ----------------------------------------------------------------------------
-- كود خصم الـ20% (migration 89) انبعت 323 مرة من 15/09 إلى 10/12/2026 ولم
-- يُستخدَم مرة واحدة. قرار المالك (2026-12-13): بدله «رصيد 100 ريال باسمك»
-- بمبلغ ثابت، يُخصم من مشتريات الأقمشة بقيمة 600 ريال أو أكثر، صالح 90 يوماً.
--
-- متوافقة مع الموقع المنشور حالياً:
--   • الكوبونات بالنسبة (20%) تبقى كما هي: إصدارها القديم، التحقق، الحجز.
--   • الكوبون الجديد = discount_amount + min_subtotal و discount_percent = NULL.
--   • دالة إصدار جديدة issue_delivery_credit_coupon (القيم ثابتة على الخادم
--     كي لا يغيّرها جهاز)؛ القديمة issue_delivery_discount_coupon لم تُمسّ.
--   • validate_discount_coupon تُعيد عمودين إضافيين في آخر الجدول.
--   • redeem_discount_coupon يفرض الحد الأدنى وسقف المبلغ للكوبون الثابت.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- الأعمدة
-- ---------------------------------------------------------------------------

ALTER TABLE public.discount_coupons
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS min_subtotal NUMERIC(12, 2);

ALTER TABLE public.discount_coupons
  ALTER COLUMN discount_percent DROP NOT NULL;

ALTER TABLE public.discount_coupons
  DROP CONSTRAINT IF EXISTS discount_coupons_discount_percent_check;

ALTER TABLE public.discount_coupons
  ADD CONSTRAINT discount_coupons_discount_kind_check CHECK (
    (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100))
    AND (discount_amount IS NULL OR discount_amount > 0)
    AND (min_subtotal IS NULL OR min_subtotal >= 0)
    AND (discount_percent IS NOT NULL OR discount_amount IS NOT NULL)
  );

COMMENT ON COLUMN public.discount_coupons.discount_amount IS
  'رصيد بمبلغ ثابت (ر.س). عند وجوده discount_percent = NULL';
COMMENT ON COLUMN public.discount_coupons.min_subtotal IS
  'أقل إجمالي مشتريات (قبل الخصم) يُقبل عنده الكود';

-- ---------------------------------------------------------------------------
-- إصدار رصيد التسليم
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.issue_delivery_credit_coupon(
  p_order_id UUID,
  p_client_name TEXT DEFAULT NULL,
  p_client_phone TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  code TEXT,
  discount_amount NUMERIC,
  min_subtotal NUMERIC,
  issued_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_new BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  -- القيم المعتمدة من المالك. تغييرها = migration جديدة.
  c_amount CONSTANT NUMERIC(12, 2) := 100;
  c_min_subtotal CONSTANT NUMERIC(12, 2) := 600;
  c_valid_days CONSTANT INTEGER := 90;
  v_existing public.discount_coupons%ROWTYPE;
  v_created public.discount_coupons%ROWTYPE;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لتوليد كود خصم' USING ERRCODE = '42501';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'معرّف الطلب مطلوب لتوليد رصيد الهدية';
  END IF;

  -- ضغطتان متتاليتان على زر الواتساب لا تولّدان رصيدين.
  PERFORM pg_advisory_xact_lock(hashtext('discount_coupon:' || p_order_id::TEXT));

  -- إعادة فتح الرسالة تُعيد الرصيد نفسه ما دام سارياً وغير مستخدَم.
  -- كوبون الـ20% القديم لنفس الطلب لا يُعاد هنا ويبقى صالحاً حتى ينتهي.
  SELECT c.* INTO v_existing
  FROM public.discount_coupons AS c
  WHERE c.order_id = p_order_id
    AND c.discount_amount IS NOT NULL
    AND c.redeemed_at IS NULL
    AND c.expires_at > now()
  ORDER BY c.issued_at DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY
    SELECT v_existing.id, v_existing.code, v_existing.discount_amount, v_existing.min_subtotal,
           v_existing.issued_at, v_existing.expires_at, FALSE;
    RETURN;
  END IF;

  INSERT INTO public.discount_coupons (
    code, discount_percent, discount_amount, min_subtotal, source,
    order_id, client_name, client_phone, expires_at
  )
  VALUES (
    private.generate_discount_coupon_code(),
    NULL,
    c_amount,
    c_min_subtotal,
    'order_delivery_credit',
    p_order_id,
    NULLIF(BTRIM(COALESCE(p_client_name, '')), ''),
    NULLIF(BTRIM(COALESCE(p_client_phone, '')), ''),
    now() + make_interval(days => c_valid_days)
  )
  RETURNING * INTO v_created;

  RETURN QUERY
  SELECT v_created.id, v_created.code, v_created.discount_amount, v_created.min_subtotal,
         v_created.issued_at, v_created.expires_at, TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_delivery_credit_coupon(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_delivery_credit_coupon(UUID, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.issue_delivery_credit_coupon(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.issue_delivery_credit_coupon(UUID, TEXT, TEXT) TO service_role;

-- ---------------------------------------------------------------------------
-- التحقق: نفس السابق + discount_amount و min_subtotal في آخر الجدول
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.validate_discount_coupon(TEXT);

CREATE FUNCTION public.validate_discount_coupon(p_code TEXT)
RETURNS TABLE (
  status TEXT,
  id UUID,
  code TEXT,
  discount_percent NUMERIC,
  client_name TEXT,
  client_phone TEXT,
  issued_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  redeemed_at TIMESTAMPTZ,
  discount_amount NUMERIC,
  min_subtotal NUMERIC
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_coupon public.discount_coupons%ROWTYPE;
  v_normalized TEXT := UPPER(BTRIM(COALESCE(p_code, '')));
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية للتحقق من أكواد الخصم' USING ERRCODE = '42501';
  END IF;

  IF v_normalized <> '' THEN
    SELECT c.* INTO v_coupon
    FROM public.discount_coupons AS c
    WHERE c.code = v_normalized;
  END IF;

  IF v_normalized = '' OR NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TEXT, NULL::NUMERIC,
                        NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::NUMERIC, NULL::NUMERIC;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    CASE
      WHEN v_coupon.redeemed_at IS NOT NULL THEN 'redeemed'
      WHEN v_coupon.expires_at <= now() THEN 'expired'
      ELSE 'valid'
    END::TEXT,
    v_coupon.id,
    v_coupon.code,
    v_coupon.discount_percent,
    v_coupon.client_name,
    v_coupon.client_phone,
    v_coupon.issued_at,
    v_coupon.expires_at,
    v_coupon.redeemed_at,
    v_coupon.discount_amount,
    v_coupon.min_subtotal;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_discount_coupon(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_discount_coupon(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.validate_discount_coupon(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_discount_coupon(TEXT) TO service_role;

-- ---------------------------------------------------------------------------
-- الحجز: الكوبون الثابت يُرفض تحت الحد الأدنى، وخصمه لا يتجاوز مبلغه
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.redeem_discount_coupon(
  p_code TEXT,
  p_income_id UUID,
  p_subtotal NUMERIC,
  p_discount NUMERIC
)
RETURNS TABLE (
  id UUID,
  code TEXT,
  discount_percent NUMERIC,
  expires_at TIMESTAMPTZ,
  redeemed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_coupon public.discount_coupons%ROWTYPE;
  v_normalized TEXT := UPPER(BTRIM(COALESCE(p_code, '')));
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لاستخدام أكواد الخصم' USING ERRCODE = '42501';
  END IF;

  IF p_income_id IS NULL THEN
    RAISE EXCEPTION 'معرّف المبيعة مطلوب لاستخدام كود الخصم';
  END IF;

  IF COALESCE(p_subtotal, 0) <= 0 OR COALESCE(p_discount, 0) < 0 THEN
    RAISE EXCEPTION 'قيم الخصم غير صالحة';
  END IF;

  IF COALESCE(p_discount, 0) > COALESCE(p_subtotal, 0) THEN
    RAISE EXCEPTION 'قيمة الخصم أكبر من إجمالي المبيعة';
  END IF;

  -- القفل يمنع استخدام الكود نفسه من جهازين في اللحظة ذاتها.
  SELECT c.* INTO v_coupon
  FROM public.discount_coupons AS c
  WHERE c.code = v_normalized
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'كود الخصم غير صحيح' USING ERRCODE = 'P0001';
  END IF;

  IF v_coupon.redeemed_at IS NOT NULL
     AND v_coupon.redeemed_income_id IS DISTINCT FROM p_income_id THEN
    RAISE EXCEPTION 'كود الخصم مستخدَم مسبقاً' USING ERRCODE = 'P0001';
  END IF;

  IF v_coupon.expires_at <= now()
     AND v_coupon.redeemed_income_id IS DISTINCT FROM p_income_id THEN
    RAISE EXCEPTION 'انتهت صلاحية كود الخصم' USING ERRCODE = 'P0001';
  END IF;

  IF v_coupon.min_subtotal IS NOT NULL AND p_subtotal < v_coupon.min_subtotal THEN
    RAISE EXCEPTION 'الرصيد يُستخدم على مشتريات بقيمة % ريال أو أكثر',
      TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM v_coupon.min_subtotal::TEXT))
      USING ERRCODE = 'P0001';
  END IF;

  IF v_coupon.discount_amount IS NOT NULL AND p_discount > v_coupon.discount_amount + 0.005 THEN
    RAISE EXCEPTION 'قيمة الخصم أكبر من رصيد الكود' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.discount_coupons AS c
  SET redeemed_at = COALESCE(c.redeemed_at, now()),
      redeemed_income_id = p_income_id,
      redeemed_subtotal = ROUND(p_subtotal, 2),
      redeemed_discount = ROUND(p_discount, 2),
      redeemed_by = (SELECT auth.uid())
  WHERE c.id = v_coupon.id
  RETURNING * INTO v_coupon;

  RETURN QUERY
  SELECT v_coupon.id, v_coupon.code, v_coupon.discount_percent, v_coupon.expires_at, v_coupon.redeemed_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_discount_coupon(TEXT, UUID, NUMERIC, NUMERIC) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.redeem_discount_coupon(TEXT, UUID, NUMERIC, NUMERIC) FROM anon;
GRANT EXECUTE ON FUNCTION public.redeem_discount_coupon(TEXT, UUID, NUMERIC, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_discount_coupon(TEXT, UUID, NUMERIC, NUMERIC) TO service_role;
