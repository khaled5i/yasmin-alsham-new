-- سلة محذوفات الطلبات — الجزء الثاني (2026-12-07)
--
-- طُبِّق مع نشر 3eb4fa9 (2026-12-07). كان يجب ألا يسبق النشر:
-- الكود المنشور حالياً يمسح الطلب مباشرة؛ بعد هذه السياسة يصير المسح بلا أثر
-- (Supabase لا يعطي خطأ عند حذف 0 صفوف) فتظهر «تم الحذف» والطلب باقٍ.
-- يعتمد على 20261207091350_orders_trash.sql (عمود deleted_at).

-- ----------------------------------------------------------------------------
-- الحذف النهائي فقط من داخل السلة: سياسة RESTRICTIVE تُضاف فوق سياسات الحذف
-- الحالية (المدير + صلاحية orders.delete)، فلا يُمسح طلب لم يمرّ بالسلة.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Orders are permanently deleted only from trash" ON public.orders;
CREATE POLICY "Orders are permanently deleted only from trash"
  ON public.orders
  AS RESTRICTIVE
  FOR DELETE
  TO authenticated, anon
  USING (deleted_at IS NOT NULL);
