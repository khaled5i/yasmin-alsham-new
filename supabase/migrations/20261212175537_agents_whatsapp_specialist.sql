-- وكيل «واتساب الزبونات» (src/lib/agents/specialists/whatsapp.ts): تاسع الوكلاء المتخصصين، بطلب المالك 2026-12-12.
-- يبدأ تحت التجربة (shadow) مثل كل وكيل جديد، والمدير يبقى آخر القائمة.
insert into public.agents (key, name, role, model, sort)
values ('whatsapp', 'واتساب الزبونات', 'specialist', 'claude-opus-5-5', 9)
on conflict (key) do nothing;

update public.agents set sort = 10 where key = 'manager' and sort = 9;
