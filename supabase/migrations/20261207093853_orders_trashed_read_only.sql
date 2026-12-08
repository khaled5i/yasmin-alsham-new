-- سلة المحذوفات: الطلب المحذوف للقراءة فقط (2026-12-07)
--
-- الطلب الجاري المحذوف يبقى ظاهراً عند الخياط المسند إليه أسبوعاً بعلامة «محذوف»،
-- ويجب ألا يستطيع أحد تعديله (إنهاء البروفا، تعليمه مكتملاً، بدء العمل...).
-- سياسة RESTRICTIVE على UPDATE تُضاف فوق كل سياسات التعديل الحالية:
-- أي تعديل لطلب deleted_at فيه غير فارغ يُرفض (يتأثر 0 صفوف).
--
-- النقل للسلة والاسترجاع يتمّان عبر trash_order / restore_order / auto_trash_expired_prebookings
-- وهي SECURITY DEFINER يملكها postgres فلا تخضع لهذه السياسة.

DROP POLICY IF EXISTS "Trashed orders are read-only" ON public.orders;
CREATE POLICY "Trashed orders are read-only"
  ON public.orders
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated, anon
  USING (deleted_at IS NULL)
  WITH CHECK (true);
