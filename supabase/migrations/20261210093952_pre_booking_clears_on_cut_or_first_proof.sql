-- الحجز المسبق يصير طلباً عادياً بمجرد ما ينقص الفستان أو تنعمل له البروفا الأولى (طلب المالك 2026-12-10).
--
-- «انقص»            = cut_at له قيمة (يضعه enforce_order_cutter_assignment).
-- «بروفا أولى انعملت» = first_proof_reviewed_at أو first_proof_customer_notified_at
--                      (نفس تعريف FIRST_PROOF_DONE_AT في src/lib/agents/facts.ts وشريط المراحل).
--
-- مشغّل BEFORE على الطلبات حتى يشمل كل الطرق (صفحة الطلبات، تابلت الورشة، اختبار الجودة، المساعد).
-- اسمه يبدأ بـ "prebooking_" فيشتغل بعد enforce_order_cutter_assignment (المشغّلات تُرتّب أبجدياً)
-- ليرى cut_at الذي يضعه ذلك المشغّل.
--
-- ملاحظة: لو أعاد أحد تفعيل «حجز مسبق» يدوياً لطلب مقصوص، سيُلغى مع أول حفظ — هذا مقصود.

CREATE OR REPLACE FUNCTION public.prebooking_clear_on_progress()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.is_pre_booking IS TRUE
     AND (NEW.cut_at IS NOT NULL
          OR NEW.first_proof_reviewed_at IS NOT NULL
          OR NEW.first_proof_customer_notified_at IS NOT NULL) THEN
    NEW.is_pre_booking := false;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prebooking_clear_on_progress ON public.orders;
CREATE TRIGGER prebooking_clear_on_progress
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.prebooking_clear_on_progress();

-- الطلبات الموجودة حالياً (المشغّل نفسه يلغي العلامة عند هذا التحديث)
UPDATE public.orders
   SET is_pre_booking = false
 WHERE is_pre_booking IS TRUE
   AND (cut_at IS NOT NULL
        OR first_proof_reviewed_at IS NOT NULL
        OR first_proof_customer_notified_at IS NOT NULL);
