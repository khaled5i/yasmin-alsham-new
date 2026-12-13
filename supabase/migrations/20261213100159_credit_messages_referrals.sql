-- ============================================================================
-- رسائل الرصيد + هدية الصاحبة (2026-12-13)
-- ----------------------------------------------------------------------------
-- يبني على 20261213094144_delivery_credit_coupons (رصيد 100 على 600، 90 يوماً).
--
-- 1) كود الصاحبة HD-XXXXXX: لكل زبونة استلمت رصيد التسليم رابط هدية
--    /hadiya/HD-XXXXXX تحوّله لصاحبتها. الصاحبة: خصم 50 ريال على أول قماش
--    من 500 ريال وفوق، مرة واحدة لكل رقم هاتف (أي كود صاحبة). صاحبة الكود:
--    +50 ريال على رصيدها عند شراء الصاحبة (تُضاف لرصيدها الساري، أو رصيد
--    جديد 50 على 600 إن كان رصيدها مستخدَماً أو منتهياً).
--    المكافأة تُمنح فقط عند وجود المبيعة فعلاً (trigger على income)،
--    وتُسترجع إن حُذفت المبيعة أو نُزع الكود منها قبل أن تُستخدَم.
-- 2) قائمة «رسائل الرصيد» في مركز الإشعارات (الإرسال يدوي بزر واتساب):
--      friend   — بعد 4 أيام من رصيد التسليم: رابط هدية الصاحبة
--      reminder — قبل 14 يوماً من انتهاء أي رصيد غير مستخدَم
--      reward   — «صاحبتك اشترت، انضاف لرصيدك 50»
--      winback  — زبونات كود الـ20% القديم (انتهت صلاحيته): رصيد 100 جديد،
--                 بحد يومي (افتراضي 25) كي لا يُعلَّم رقم المحل كمزعج.
--    credit_message_log يمنع تكرار أي رسالة (kind + ref_key فريدان).
-- كل الجداول مغلقة عن المتصفح؛ الوصول عبر الدوال فقط.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- الجداول
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.referral_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  referrer_coupon_id UUID REFERENCES public.discount_coupons(id) ON DELETE SET NULL,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  referrer_name TEXT,
  referrer_phone TEXT,
  referrer_phone_key TEXT,
  friend_discount NUMERIC(12, 2) NOT NULL DEFAULT 50 CHECK (friend_discount > 0),
  friend_min_subtotal NUMERIC(12, 2) NOT NULL DEFAULT 500 CHECK (friend_min_subtotal >= 0),
  reward_amount NUMERIC(12, 2) NOT NULL DEFAULT 50 CHECK (reward_amount >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID
);

CREATE UNIQUE INDEX IF NOT EXISTS referral_codes_one_per_coupon
  ON public.referral_codes (referrer_coupon_id) WHERE referrer_coupon_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.referral_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id UUID NOT NULL REFERENCES public.referral_codes(id) ON DELETE CASCADE,
  income_id UUID NOT NULL UNIQUE,
  code TEXT NOT NULL,
  buyer_phone_key TEXT NOT NULL,
  subtotal NUMERIC(12, 2) NOT NULL,
  discount NUMERIC(12, 2) NOT NULL,
  reward_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  reward_kind TEXT CHECK (reward_kind IN ('added', 'new')),
  reward_coupon_id UUID REFERENCES public.discount_coupons(id) ON DELETE SET NULL,
  rewarded_at TIMESTAMPTZ,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  redeemed_by UUID
);

CREATE INDEX IF NOT EXISTS referral_redemptions_buyer_phone_key
  ON public.referral_redemptions (buyer_phone_key);

CREATE TABLE IF NOT EXISTS public.credit_message_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('friend', 'reminder', 'reward', 'winback')),
  ref_key TEXT NOT NULL,
  client_phone_key TEXT,
  skipped BOOLEAN NOT NULL DEFAULT FALSE,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_by UUID,
  UNIQUE (kind, ref_key)
);

ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_message_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.referral_codes FROM anon, authenticated;
REVOKE ALL ON TABLE public.referral_redemptions FROM anon, authenticated;
REVOKE ALL ON TABLE public.credit_message_log FROM anon, authenticated;
GRANT ALL ON TABLE public.referral_codes TO service_role;
GRANT ALL ON TABLE public.referral_redemptions TO service_role;
GRANT ALL ON TABLE public.credit_message_log TO service_role;

-- ---------------------------------------------------------------------------
-- أدوات داخلية
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.generate_referral_code()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code TEXT;
  v_attempt INTEGER := 0;
BEGIN
  LOOP
    v_attempt := v_attempt + 1;
    SELECT 'HD-' || string_agg(substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::INTEGER, 1), '')
      INTO v_code
      FROM generate_series(1, 6);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.referral_codes AS r WHERE r.code = v_code)
          AND NOT EXISTS (SELECT 1 FROM public.influencer_codes AS i WHERE i.code = v_code);
    IF v_attempt >= 50 THEN
      RAISE EXCEPTION 'تعذّر توليد كود صاحبة فريد';
    END IF;
  END LOOP;
  RETURN v_code;
END;
$function$;

REVOKE ALL ON FUNCTION private.generate_referral_code() FROM PUBLIC, anon, authenticated;

-- منح مكافأة صاحبة الكود (مرة واحدة لكل استخدام، وفقط عند وجود المبيعة)
CREATE OR REPLACE FUNCTION private.grant_referral_reward(p_redemption_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_red public.referral_redemptions%ROWTYPE;
  v_ref public.referral_codes%ROWTYPE;
  v_coupon public.discount_coupons%ROWTYPE;
  v_new_id UUID;
BEGIN
  SELECT * INTO v_red FROM public.referral_redemptions WHERE id = p_redemption_id FOR UPDATE;
  IF NOT FOUND OR v_red.rewarded_at IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_ref FROM public.referral_codes WHERE id = v_red.referral_id;
  IF NOT FOUND OR v_ref.reward_amount <= 0 THEN
    UPDATE public.referral_redemptions SET rewarded_at = now(), reward_amount = 0 WHERE id = v_red.id;
    RETURN;
  END IF;

  SELECT * INTO v_coupon
  FROM public.discount_coupons
  WHERE id = v_ref.referrer_coupon_id
    AND discount_amount IS NOT NULL
    AND redeemed_at IS NULL
    AND expires_at > now()
  FOR UPDATE;

  IF FOUND THEN
    -- يُضاف للرصيد الساري، وتُمدّ صلاحيته لشهر على الأقل كي تلحق تستخدمه
    UPDATE public.discount_coupons
    SET discount_amount = discount_amount + v_ref.reward_amount,
        expires_at = GREATEST(expires_at, now() + INTERVAL '30 days')
    WHERE id = v_coupon.id;

    UPDATE public.referral_redemptions
    SET reward_kind = 'added', reward_coupon_id = v_coupon.id,
        reward_amount = v_ref.reward_amount, rewarded_at = now()
    WHERE id = v_red.id;
  ELSE
    INSERT INTO public.discount_coupons (
      code, discount_percent, discount_amount, min_subtotal, source,
      order_id, client_name, client_phone, expires_at
    ) VALUES (
      private.generate_discount_coupon_code(), NULL, v_ref.reward_amount, 600, 'referral_reward',
      v_ref.order_id, v_ref.referrer_name, v_ref.referrer_phone, now() + INTERVAL '90 days'
    )
    RETURNING id INTO v_new_id;

    UPDATE public.referral_redemptions
    SET reward_kind = 'new', reward_coupon_id = v_new_id,
        reward_amount = v_ref.reward_amount, rewarded_at = now()
    WHERE id = v_red.id;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.grant_referral_reward(UUID) FROM PUBLIC, anon, authenticated;

-- إلغاء استخدام كود صاحبة (المبيعة حُذفت أو نُزع الكود أو فشل حفظها)
CREATE OR REPLACE FUNCTION private.reverse_referral_redemption(p_redemption_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_red public.referral_redemptions%ROWTYPE;
BEGIN
  SELECT * INTO v_red FROM public.referral_redemptions WHERE id = p_redemption_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- المكافأة تُسترجع فقط إن لم تُستخدَم بعد؛ المستخدَمة تبقى (صرفتها الزبونة فعلاً)
  IF v_red.reward_kind = 'added' AND v_red.reward_coupon_id IS NOT NULL THEN
    UPDATE public.discount_coupons
    SET discount_amount = discount_amount - v_red.reward_amount
    WHERE id = v_red.reward_coupon_id
      AND redeemed_at IS NULL
      AND discount_amount - v_red.reward_amount > 0;
  ELSIF v_red.reward_kind = 'new' AND v_red.reward_coupon_id IS NOT NULL THEN
    DELETE FROM public.discount_coupons
    WHERE id = v_red.reward_coupon_id
      AND redeemed_at IS NULL;
  END IF;

  DELETE FROM public.referral_redemptions WHERE id = v_red.id;
END;
$function$;

REVOKE ALL ON FUNCTION private.reverse_referral_redemption(UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- trigger على income: منح المكافأة عند وجود المبيعة، واسترجاعها عند الحذف/النزع
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.sync_referral_redemption()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_red public.referral_redemptions%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT * INTO v_red FROM public.referral_redemptions WHERE income_id = OLD.id;
    IF FOUND THEN
      PERFORM private.reverse_referral_redemption(v_red.id);
    END IF;
    RETURN OLD;
  END IF;

  SELECT * INTO v_red FROM public.referral_redemptions WHERE income_id = NEW.id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_red.code IS DISTINCT FROM upper(btrim(COALESCE(NEW.coupon_code, ''))) THEN
    PERFORM private.reverse_referral_redemption(v_red.id);
  ELSIF v_red.rewarded_at IS NULL THEN
    PERFORM private.grant_referral_reward(v_red.id);
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.sync_referral_redemption() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sync_referral_redemption ON public.income;
CREATE TRIGGER sync_referral_redemption
  AFTER INSERT OR UPDATE OR DELETE ON public.income
  FOR EACH ROW EXECUTE FUNCTION private.sync_referral_redemption();

-- ---------------------------------------------------------------------------
-- كود الصاحبة في مبيعات الأقمشة
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_referral_code(
  p_code TEXT,
  p_client_phone TEXT,
  p_income_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_ref public.referral_codes%ROWTYPE;
  v_phone_key TEXT := private.influencer_phone_key(p_client_phone);
  v_status TEXT := 'valid';
  v_same BOOLEAN := FALSE;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية للتحقق من أكواد الخصم' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ref FROM public.referral_codes
  WHERE code = upper(regexp_replace(COALESCE(p_code, ''), '\s', '', 'g'));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  v_same := p_income_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.referral_redemptions
    WHERE income_id = p_income_id AND referral_id = v_ref.id
  );

  IF v_ref.expires_at <= now() AND NOT v_same THEN
    v_status := 'expired';
  ELSIF v_phone_key IS NULL OR length(v_phone_key) < 9 THEN
    v_status := 'phone_required';
  ELSIF v_phone_key = v_ref.referrer_phone_key THEN
    v_status := 'self';
  ELSIF EXISTS (
    SELECT 1 FROM public.referral_redemptions AS r
    WHERE r.buyer_phone_key = v_phone_key
      AND r.income_id IS DISTINCT FROM p_income_id
      AND (EXISTS (SELECT 1 FROM public.income AS i WHERE i.id = r.income_id)
           OR r.redeemed_at > now() - INTERVAL '15 minutes')
  ) THEN
    v_status := 'used_by_phone';
  END IF;

  RETURN jsonb_build_object(
    'status', v_status,
    'id', v_ref.id,
    'code', v_ref.code,
    'discount_amount', v_ref.friend_discount,
    'min_subtotal', v_ref.friend_min_subtotal,
    'referrer_name', v_ref.referrer_name,
    'expires_at', v_ref.expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_referral_code(TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_referral_code(TEXT, TEXT, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.redeem_referral_code(
  p_code TEXT,
  p_income_id UUID,
  p_client_phone TEXT,
  p_subtotal NUMERIC,
  p_discount NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_ref public.referral_codes%ROWTYPE;
  v_prior public.referral_redemptions%ROWTYPE;
  v_phone_key TEXT := private.influencer_phone_key(p_client_phone);
  v_same BOOLEAN := FALSE;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لاستخدام أكواد الخصم' USING ERRCODE = '42501';
  END IF;
  IF p_income_id IS NULL THEN
    RAISE EXCEPTION 'معرّف المبيعة مطلوب لاستخدام كود الخصم';
  END IF;
  IF v_phone_key IS NULL OR length(v_phone_key) < 9 THEN
    RAISE EXCEPTION 'أدخلي رقم هاتف العميلة لاستخدام كود الصاحبة' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(p_subtotal, 0) <= 0 OR COALESCE(p_discount, 0) < 0 OR p_discount > p_subtotal THEN
    RAISE EXCEPTION 'قيم الخصم غير صالحة';
  END IF;

  SELECT * INTO v_ref FROM public.referral_codes
  WHERE code = upper(regexp_replace(COALESCE(p_code, ''), '\s', '', 'g'))
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'كود الخصم غير صحيح' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_prior FROM public.referral_redemptions WHERE income_id = p_income_id;
  v_same := FOUND AND v_prior.referral_id = v_ref.id;

  IF v_ref.expires_at <= now() AND NOT v_same THEN
    RAISE EXCEPTION 'انتهت صلاحية كود الصاحبة' USING ERRCODE = 'P0001';
  END IF;
  IF v_phone_key = v_ref.referrer_phone_key THEN
    RAISE EXCEPTION 'كود الصاحبة لا تستخدمه صاحبته — هو هدية لصديقاتها' USING ERRCODE = 'P0001';
  END IF;
  IF p_subtotal < v_ref.friend_min_subtotal THEN
    RAISE EXCEPTION 'هدية الصاحبة على مشتريات بقيمة % ريال أو أكثر',
      TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM v_ref.friend_min_subtotal::TEXT))
      USING ERRCODE = 'P0001';
  END IF;
  IF p_discount > v_ref.friend_discount + 0.005 THEN
    RAISE EXCEPTION 'قيمة الخصم أكبر من هدية الصاحبة' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.referral_redemptions AS r
    WHERE r.buyer_phone_key = v_phone_key
      AND r.income_id <> p_income_id
      AND (EXISTS (SELECT 1 FROM public.income AS i WHERE i.id = r.income_id)
           OR r.redeemed_at > now() - INTERVAL '15 minutes')
  ) THEN
    RAISE EXCEPTION 'هذه العميلة استخدمت هدية صاحبة من قبل (مرة وحدة لكل رقم)' USING ERRCODE = 'P0001';
  END IF;

  IF v_same THEN
    UPDATE public.referral_redemptions
    SET buyer_phone_key = v_phone_key, subtotal = ROUND(p_subtotal, 2), discount = ROUND(p_discount, 2)
    WHERE id = v_prior.id;
  ELSE
    IF v_prior.id IS NOT NULL THEN
      PERFORM private.reverse_referral_redemption(v_prior.id);
    END IF;
    INSERT INTO public.referral_redemptions (
      referral_id, income_id, code, buyer_phone_key, subtotal, discount, redeemed_by
    ) VALUES (
      v_ref.id, p_income_id, v_ref.code, v_phone_key, ROUND(p_subtotal, 2), ROUND(p_discount, 2), auth.uid()
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_ref.id,
    'code', v_ref.code,
    'discount_amount', v_ref.friend_discount,
    'referrer_name', v_ref.referrer_name
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_referral_code(TEXT, UUID, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_referral_code(TEXT, UUID, TEXT, NUMERIC, NUMERIC) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.release_referral_code(p_income_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_red public.referral_redemptions%ROWTYPE;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لتحرير أكواد الخصم' USING ERRCODE = '42501';
  END IF;
  IF p_income_id IS NULL THEN
    RETURN 0;
  END IF;
  -- مبيعة محفوظة فعلاً تمرّ عبر الـ trigger لا من هنا
  SELECT * INTO v_red FROM public.referral_redemptions AS r
  WHERE r.income_id = p_income_id
    AND NOT EXISTS (SELECT 1 FROM public.income AS i WHERE i.id = p_income_id);
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  PERFORM private.reverse_referral_redemption(v_red.id);
  RETURN 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.release_referral_code(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_referral_code(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- صفحة الهدية العامة /hadiya/[code] — من الخادم بمفتاح الخدمة فقط
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_referral_gift(p_code TEXT, p_count_view BOOLEAN DEFAULT TRUE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_ref public.referral_codes%ROWTYPE;
BEGIN
  SELECT * INTO v_ref FROM public.referral_codes
  WHERE code = upper(regexp_replace(COALESCE(p_code, ''), '\s', '', 'g'));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF p_count_view THEN
    UPDATE public.referral_codes
    SET views = views + 1, last_viewed_at = now()
    WHERE id = v_ref.id;
  END IF;

  -- الاسم الأول فقط؛ لا رقم ولا معلومات طلب
  RETURN jsonb_build_object(
    'status', CASE WHEN v_ref.expires_at <= now() THEN 'expired' ELSE 'valid' END,
    'code', v_ref.code,
    'referrer_first_name', NULLIF(split_part(btrim(COALESCE(v_ref.referrer_name, '')), ' ', 1), ''),
    'discount_amount', v_ref.friend_discount,
    'min_subtotal', v_ref.friend_min_subtotal,
    'expires_at', v_ref.expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_referral_gift(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_referral_gift(TEXT, BOOLEAN) TO service_role;

-- ---------------------------------------------------------------------------
-- قائمة «رسائل الرصيد»
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.credit_messages_due(p_winback_daily INTEGER DEFAULT 25)
RETURNS TABLE (
  kind TEXT,
  ref_key TEXT,
  client_name TEXT,
  client_phone TEXT,
  order_id UUID,
  coupon_id UUID,
  code TEXT,
  amount NUMERIC,
  min_subtotal NUMERIC,
  expires_at TIMESTAMPTZ,
  due_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_sent_today INTEGER;
  v_winback_left INTEGER;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_sent_today
  FROM public.credit_message_log AS l
  WHERE l.kind = 'winback'
    AND (l.sent_at AT TIME ZONE 'Asia/Riyadh')::DATE = private.influencer_riyadh_today();
  v_winback_left := GREATEST(0, COALESCE(p_winback_daily, 25) - v_sent_today);

  RETURN QUERY
  -- 1) رابط هدية الصاحبة: بعد 4 أيام من رصيد التسليم (خلال 30 يوماً منه)
  SELECT 'friend'::TEXT, c.id::TEXT, c.client_name, c.client_phone, c.order_id, c.id,
         c.code, c.discount_amount, c.min_subtotal, c.expires_at,
         c.issued_at + INTERVAL '4 days'
  FROM public.discount_coupons AS c
  WHERE c.source = 'order_delivery_credit'
    AND c.client_phone IS NOT NULL
    AND c.issued_at <= now() - INTERVAL '4 days'
    AND c.issued_at > now() - INTERVAL '30 days'
    AND NOT EXISTS (SELECT 1 FROM public.credit_message_log AS l
                    WHERE l.kind = 'friend' AND l.ref_key = c.id::TEXT)

  UNION ALL
  -- 2) تذكير: قبل 14 يوماً من انتهاء أي رصيد غير مستخدَم
  SELECT 'reminder'::TEXT, c.id::TEXT, c.client_name, c.client_phone, c.order_id, c.id,
         c.code, c.discount_amount, c.min_subtotal, c.expires_at,
         c.expires_at - INTERVAL '14 days'
  FROM public.discount_coupons AS c
  WHERE c.discount_amount IS NOT NULL
    AND c.client_phone IS NOT NULL
    AND c.redeemed_at IS NULL
    AND c.expires_at > now() + INTERVAL '1 day'
    AND c.expires_at <= now() + INTERVAL '14 days'
    AND NOT EXISTS (SELECT 1 FROM public.credit_message_log AS l
                    WHERE l.kind = 'reminder' AND l.ref_key = c.id::TEXT)

  UNION ALL
  -- 3) مكافأة: صاحبتها اشترت بالكود (المبيعة موجودة والمكافأة مُنحت)
  SELECT 'reward'::TEXT, r.id::TEXT, rc.referrer_name, rc.referrer_phone, rc.order_id, c.id,
         c.code, c.discount_amount, c.min_subtotal, c.expires_at,
         r.rewarded_at
  FROM public.referral_redemptions AS r
  JOIN public.referral_codes AS rc ON rc.id = r.referral_id
  JOIN public.discount_coupons AS c ON c.id = r.reward_coupon_id
  WHERE r.rewarded_at IS NOT NULL
    AND rc.referrer_phone IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.income AS i WHERE i.id = r.income_id)
    AND NOT EXISTS (SELECT 1 FROM public.credit_message_log AS l
                    WHERE l.kind = 'reward' AND l.ref_key = r.id::TEXT)

  UNION ALL
  -- 4) استرجاع زبونات كود الـ20% (بعد انتهاء صلاحيته)، الأقدم أولاً، بحد يومي
  SELECT * FROM (
    SELECT 'winback'::TEXT, o.phone_key, o.client_name, o.client_phone, o.order_id, NULL::UUID,
           NULL::TEXT, 100::NUMERIC, 600::NUMERIC, NULL::TIMESTAMPTZ, o.expires_at
    FROM (
      SELECT DISTINCT ON (private.influencer_phone_key(c.client_phone))
             private.influencer_phone_key(c.client_phone) AS phone_key,
             c.client_name, c.client_phone, c.order_id, c.expires_at
      FROM public.discount_coupons AS c
      WHERE c.discount_percent IS NOT NULL
        AND c.client_phone IS NOT NULL
      ORDER BY private.influencer_phone_key(c.client_phone), c.issued_at DESC
    ) AS o
    WHERE length(COALESCE(o.phone_key, '')) = 9
      AND o.expires_at <= now()
      -- زبونة رجعت وصار عندها رصيد تسليم جديد ما بتحتاج رسالة استرجاع
      AND NOT EXISTS (SELECT 1 FROM public.discount_coupons AS d
                      WHERE d.discount_amount IS NOT NULL
                        AND d.source <> 'winback_credit'
                        AND private.influencer_phone_key(d.client_phone) = o.phone_key)
      AND NOT EXISTS (SELECT 1 FROM public.credit_message_log AS l
                      WHERE l.kind = 'winback' AND l.ref_key = o.phone_key)
    ORDER BY o.expires_at ASC
    LIMIT v_winback_left
  ) AS w;
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_messages_due(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credit_messages_due(INTEGER) TO authenticated, service_role;

-- أرقام للعرض: كم زبونة قديمة باقية، وكم انبعت اليوم
CREATE OR REPLACE FUNCTION public.credit_messages_summary()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_remaining INTEGER;
  v_waiting INTEGER;
  v_sent_today INTEGER;
  v_sent_total INTEGER;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية' USING ERRCODE = '42501';
  END IF;

  WITH o AS (
    SELECT DISTINCT ON (private.influencer_phone_key(c.client_phone))
           private.influencer_phone_key(c.client_phone) AS phone_key, c.expires_at
    FROM public.discount_coupons AS c
    WHERE c.discount_percent IS NOT NULL AND c.client_phone IS NOT NULL
    ORDER BY private.influencer_phone_key(c.client_phone), c.issued_at DESC
  )
  SELECT
    count(*) FILTER (WHERE o.expires_at <= now()),
    count(*) FILTER (WHERE o.expires_at > now())
  INTO v_remaining, v_waiting
  FROM o
  WHERE length(COALESCE(o.phone_key, '')) = 9
    AND NOT EXISTS (SELECT 1 FROM public.discount_coupons AS d
                    WHERE d.discount_amount IS NOT NULL
                      AND d.source <> 'winback_credit'
                      AND private.influencer_phone_key(d.client_phone) = o.phone_key)
    AND NOT EXISTS (SELECT 1 FROM public.credit_message_log AS l
                    WHERE l.kind = 'winback' AND l.ref_key = o.phone_key);

  SELECT
    count(*) FILTER (WHERE (l.sent_at AT TIME ZONE 'Asia/Riyadh')::DATE = private.influencer_riyadh_today()),
    count(*)
  INTO v_sent_today, v_sent_total
  FROM public.credit_message_log AS l
  WHERE l.kind = 'winback' AND NOT l.skipped;

  RETURN jsonb_build_object(
    'winback_remaining', v_remaining,
    'winback_waiting_old_coupon', v_waiting,
    'winback_sent_today', v_sent_today,
    'winback_sent_total', v_sent_total
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_messages_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credit_messages_summary() TO authenticated, service_role;

-- تجهيز رابط هدية الصاحبة لرصيد تسليم (idempotent)
CREATE OR REPLACE FUNCTION public.prepare_friend_referral(p_coupon_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_coupon public.discount_coupons%ROWTYPE;
  v_ref public.referral_codes%ROWTYPE;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_coupon FROM public.discount_coupons WHERE id = p_coupon_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الرصيد غير موجود' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('referral:' || p_coupon_id::TEXT));

  SELECT * INTO v_ref FROM public.referral_codes WHERE referrer_coupon_id = p_coupon_id;
  IF NOT FOUND THEN
    INSERT INTO public.referral_codes (
      code, referrer_coupon_id, order_id, referrer_name, referrer_phone, referrer_phone_key,
      expires_at, created_by
    ) VALUES (
      private.generate_referral_code(), v_coupon.id, v_coupon.order_id, v_coupon.client_name,
      v_coupon.client_phone, private.influencer_phone_key(v_coupon.client_phone),
      now() + INTERVAL '90 days', auth.uid()
    )
    RETURNING * INTO v_ref;
  END IF;

  RETURN jsonb_build_object(
    'code', v_ref.code,
    'friend_discount', v_ref.friend_discount,
    'friend_min_subtotal', v_ref.friend_min_subtotal,
    'reward_amount', v_ref.reward_amount,
    'expires_at', v_ref.expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.prepare_friend_referral(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_friend_referral(UUID) TO authenticated, service_role;

-- تجهيز رصيد استرجاع زبونة قديمة (idempotent لكل رقم)
CREATE OR REPLACE FUNCTION public.prepare_winback_credit(p_phone_key TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_key TEXT := private.influencer_phone_key(p_phone_key);
  v_old public.discount_coupons%ROWTYPE;
  v_credit public.discount_coupons%ROWTYPE;
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية' USING ERRCODE = '42501';
  END IF;
  IF v_key IS NULL OR length(v_key) < 9 THEN
    RAISE EXCEPTION 'رقم غير صالح' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('winback:' || v_key));

  SELECT * INTO v_credit FROM public.discount_coupons AS d
  WHERE d.discount_amount IS NOT NULL
    AND d.redeemed_at IS NULL
    AND d.expires_at > now()
    AND private.influencer_phone_key(d.client_phone) = v_key
  ORDER BY d.issued_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO v_old FROM public.discount_coupons AS c
    WHERE c.discount_percent IS NOT NULL
      AND private.influencer_phone_key(c.client_phone) = v_key
    ORDER BY c.issued_at DESC
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ما في زبونة قديمة بهالرقم' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.discount_coupons (
      code, discount_percent, discount_amount, min_subtotal, source,
      order_id, client_name, client_phone, expires_at
    ) VALUES (
      private.generate_discount_coupon_code(), NULL, 100, 600, 'winback_credit',
      v_old.order_id, v_old.client_name, v_old.client_phone, now() + INTERVAL '90 days'
    )
    RETURNING * INTO v_credit;
  END IF;

  RETURN jsonb_build_object(
    'coupon_id', v_credit.id,
    'code', v_credit.code,
    'amount', v_credit.discount_amount,
    'min_subtotal', v_credit.min_subtotal,
    'expires_at', v_credit.expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.prepare_winback_credit(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_winback_credit(TEXT) TO authenticated, service_role;

-- تسجيل الإرسال (أو التخطي) — يمنع ظهور الرسالة مرة ثانية
CREATE OR REPLACE FUNCTION public.mark_credit_message(
  p_kind TEXT,
  p_ref_key TEXT,
  p_client_phone TEXT DEFAULT NULL,
  p_skipped BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT private.discount_coupon_user_is_active() THEN
    RAISE EXCEPTION 'ليس لديك صلاحية' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('friend', 'reminder', 'reward', 'winback') OR COALESCE(p_ref_key, '') = '' THEN
    RAISE EXCEPTION 'نوع رسالة غير صالح';
  END IF;

  INSERT INTO public.credit_message_log (kind, ref_key, client_phone_key, skipped, sent_by)
  VALUES (p_kind, p_ref_key, private.influencer_phone_key(p_client_phone), COALESCE(p_skipped, FALSE), auth.uid())
  ON CONFLICT (kind, ref_key) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_credit_message(TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_credit_message(TEXT, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;
