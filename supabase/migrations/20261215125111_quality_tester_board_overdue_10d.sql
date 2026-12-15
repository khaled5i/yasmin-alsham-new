-- =============================================================================
-- لوحة الاختبارات: المتأخرة آخر 10 أيام (تصحيح 20261215125011 اللي كان 21 يوم للنهائي والثانية)
--
-- المالك: الورشة متأخرة ولسا ما ماشية عالنظام، فاختبارات اليوم مو بس اللي موعدها اليوم.
-- quality_tester_board يضيف لليوم والغد ما فات موعده ولسا ما نجح اختباره:
--   الفستان النهائي اللي أنهاه الخياط، البروفا الثانية المعلّمة جاهزة،
--   والبروفا الأولى: كلها من آخر 10 أيام (الأقدم على الأغلب تسلّم بدون ما ينحدّث بالنظام). كل بند فيه overdue، وsmart = في ورقة اختبار ذكية جاهزة.
-- باقي الدالة حرفياً من 20261214095608_quality_tester_panel.sql.
-- التراجع: أعد تعريف quality_tester_board من 20261214095608_quality_tester_panel.sql.
-- =============================================================================

create or replace function public.quality_tester_board(p_day date default null, p_query text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Riyadh')::date;
  v_day date := coalesce(p_day, (now() at time zone 'Asia/Riyadh')::date + 1);
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_like text;
  v_digits text;
  result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if not public.staff_can('quality.tester') then
    raise exception 'quality_tester_not_allowed' using errcode = '42501';
  end if;
  if v_day < v_today - 60 or v_day > v_today + 60 then
    raise exception 'invalid_day' using errcode = '22023';
  end if;
  if v_query is not null and length(v_query) > 60 then
    v_query := left(v_query, 60);
  end if;

  v_like := '%' || replace(replace(replace(coalesce(v_query, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_digits := regexp_replace(coalesce(v_query, ''), '\D', '', 'g');

  with base as (
    select o.id, o.order_number, nullif(btrim(o.client_name), '') as client_name, o.client_phone,
           o.status, o.worker_id, o.proof_delivery_date,
           coalesce(o.has_second_proof, false) as has_second_proof,
           coalesce(o.second_proof_completed, false) as second_proof_completed,
           coalesce(o.second_proof_date, o.due_date - 1) as second_proof_day,
           coalesce(o.customer_due_date, o.due_date) as delivery_day,
           o.first_proof_review_status, o.second_proof_review_status, o.final_review_status,
           coalesce(o.admin_confirmed, false) as admin_confirmed,
           o.created_at
    from public.orders o
    where o.deleted_at is null
      and not coalesce(o.is_pre_booking, false)
      and o.status <> 'cancelled'
  ),
  found_orders as (
    select b.*
    from base b
    where v_query is not null
      and (
        coalesce(b.order_number, '') ilike v_like
        or coalesce(b.client_name, '') ilike v_like
        or (length(v_digits) >= 4 and regexp_replace(coalesce(b.client_phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
      )
    order by (coalesce(b.order_number, '') = v_query) desc, b.created_at desc
    limit 15
  ),
  picked as (
    select 'first_proof'::text as stage, 1 as sort, b.*, b.proof_delivery_date as due, true as ready,
           b.first_proof_review_status as review_status, false as overdue
    from base b
    where v_query is null and b.proof_delivery_date = v_day and b.status in ('pending', 'in_progress')
    union all
    select 'second_proof', 2, b.*, b.second_proof_day, b.second_proof_completed, b.second_proof_review_status, false
    from base b
    where v_query is null and b.has_second_proof and b.second_proof_day = v_day
      and b.status in ('pending', 'in_progress')
    union all
    select 'final_dress', 3, b.*, b.delivery_day, b.status in ('completed', 'delivered'), b.final_review_status, false
    from base b
    where v_query is null and b.delivery_day = v_day and b.status <> 'delivered'
    -- متأخرة (15 ديسمبر): الورشة متأخرة عن مواعيدها، فما فات موعده ولسا ما نجح اختباره يظهر
    -- مع اليوم والغد: الفستان النهائي اللي أنهاه الخياط، البروفا الثانية اللي علّمها جاهزة،
    -- والبروفا الأولى من آخر 10 أيام.
    union all
    select 'first_proof', 1, b.*, b.proof_delivery_date, true, b.first_proof_review_status, true
    from base b
    where v_query is null and v_day >= v_today
      and b.proof_delivery_date < v_today and b.proof_delivery_date >= v_today - 10
      and b.status in ('pending', 'in_progress')
      and coalesce(b.first_proof_review_status, 'pending') <> 'passed'
    union all
    select 'second_proof', 2, b.*, b.second_proof_day, true, b.second_proof_review_status, true
    from base b
    where v_query is null and v_day >= v_today and b.has_second_proof and b.second_proof_completed
      and b.second_proof_day < v_today and b.second_proof_day >= v_today - 10
      and b.status in ('pending', 'in_progress')
      and coalesce(b.second_proof_review_status, 'pending') <> 'passed'
    union all
    select 'final_dress', 3, b.*, b.delivery_day, true, b.final_review_status, true
    from base b
    where v_query is null and v_day >= v_today and b.status = 'completed'
      and b.delivery_day < v_today and b.delivery_day >= v_today - 10
      and coalesce(b.final_review_status, 'pending') <> 'passed'
    union all
    select 'first_proof', 1, f.*, f.proof_delivery_date, true, f.first_proof_review_status, false
    from found_orders f
    union all
    select 'second_proof', 2, f.*, f.second_proof_day, f.second_proof_completed, f.second_proof_review_status, false
    from found_orders f
    where f.has_second_proof
    union all
    select 'final_dress', 3, f.*, f.delivery_day, f.status in ('completed', 'delivered'), f.final_review_status, false
    from found_orders f
  )
  select jsonb_build_object(
    'today', v_today,
    'day', v_day,
    'query', v_query,
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'key', p.stage || ':' || p.id,
      'stage', p.stage,
      'order_id', p.id,
      'order_number', p.order_number,
      'client_name', p.client_name,
      'order_status', p.status,
      'due', p.due,
      'ready', p.ready,
      'has_second_proof', p.has_second_proof,
      'admin_confirmed', p.admin_confirmed,
      'tailor', nullif(btrim(tu.full_name), ''),
      'review_status', coalesce(p.review_status, 'pending'),
      'main_by', m.name,
      'main_by_me', m.reviewed_by = (select auth.uid()),
      'main_at', m.created_at,
      'main_attempts', coalesce(m.attempts, 0),
      'check_status', c.status,
      'check_by', c.name,
      'check_at', c.created_at,
      'overdue', p.overdue,
      'smart', exists (
        select 1 from public.quality_test_plans qp
        where qp.order_id = p.id and qp.stage = p.stage and qp.status = 'ready'
      )
    ) order by p.sort, p.overdue desc, p.due nulls last, p.order_number), '[]'::jsonb)
  ) into result
  from picked p
  left join public.workers tw on tw.id = p.worker_id
  left join public.users tu on tu.id = tw.user_id
  left join lateral (
    select a.reviewed_by, a.created_at, nullif(btrim(u.full_name), '') as name,
           (select count(*) from public.order_quality_review_attempts x
             where x.order_id = p.id and x.stage = p.stage and not x.independent) as attempts
    from public.order_quality_review_attempts a
    left join public.users u on u.id = a.reviewed_by
    where a.order_id = p.id and a.stage = p.stage and not a.independent
    order by a.attempt_number desc
    limit 1
  ) m on true
  left join lateral (
    select a.status, a.created_at, nullif(btrim(u.full_name), '') as name
    from public.order_quality_review_attempts a
    left join public.users u on u.id = a.reviewed_by
    where a.order_id = p.id and a.stage = p.stage and a.independent
    order by a.attempt_number desc
    limit 1
  ) c on true;

  return result;
end;
$$;
