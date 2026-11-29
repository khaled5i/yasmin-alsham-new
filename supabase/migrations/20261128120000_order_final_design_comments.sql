-- =============================================================================
-- التصميم النهائي للطلب (صورة الفستان المولّدة بالذكاء الاصطناعي بعد قصّها أمام/خلف)
--
-- مصفوفة بنفس بنية design_comments (تعليق لكل عرض: view/image/annotations/drawings/
-- compositeImage) لكن في عمود مستقل، حتى لا يختلط التصميم النهائي بالرسمة الأصلية
-- في الأماكن التي تقرأ design_comments (عرض الخياط، تنقيح الملخص، الصورة المصغّرة).
-- الصور روابط Storage (bucket order-images/ai-dress/final) وليست base64.
--
-- إضافة فقط: عمود جديد بقيمة افتراضية، لا يمس أي سياسة أو بيانات قائمة.
-- الكود يرسل العمود فقط عند وجود تصميم نهائي، فإنشاء الطلبات العادية لا يتأثر
-- إن نُشر الكود قبل تطبيق هذه الهجرة.
--
-- التراجع:
--   alter table public.orders drop column if exists final_design_comments;
-- =============================================================================

alter table public.orders
  add column if not exists final_design_comments jsonb not null default '[]'::jsonb;

comment on column public.orders.final_design_comments is
  'التصميم النهائي (أمام/خلف) من صورة الفستان المولّدة بالذكاء الاصطناعي، مع تعديلات الرسم عليها';
