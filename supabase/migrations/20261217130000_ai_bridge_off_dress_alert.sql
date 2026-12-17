-- =============================================================================
-- تنبيه على جوال المالك (فقاعة المساعد) لما كمبيوتر الذكاء الاصطناعي طافي — 17 ديسمبر 2026
--
-- يوم 16 ديسمبر انطفى الجسر من 10:32 الصبح لتاني يوم، وضاعت صور 7 طلبات. من اليوم التوليد التلقائي بيحط المهمة
-- بالدور (ai_dress_jobs.stage = 'queued') لما الكمبيوتر طافي، والتنبيه هاد بيقول للمالك يشغّله:
--   الجسر ما بعت نبضة من 15 دقيقة، و(في صور فساتين ناطرة بالدور، أو الساعة 4 العصر وبعد بتوقيت الرياض).
-- assistant_generate_alerts بيضيف التنبيهات بين 9 الصبح و11 الليل بس، وبيسكّره لحاله أول ما يرجع الجسر.
-- النوع quality_test_waiting لأن الفقاعة المركّبة بتعرض هالأنواع بس (متل تنبيه «كمبيوتر المساعد طافي» للأوراق الذكية).
--
-- التراجع: إعادة تعريف assistant_alert_candidates بدون الجزء الأخير (كما في 20261207101300 + quality).
-- =============================================================================

create or replace function public.assistant_alert_candidates()
 returns table(alert_key text, alert_type text, title text, body text, since timestamp with time zone, phone text, customer_name text, order_id uuid, order_number text)
 language sql
 stable security definer
 set search_path to ''
as $function$
  with riyadh as (select (now() at time zone 'Asia/Riyadh')::date as today),
  wa as (
    select m.customer_wa_id,
           max(m.sent_at) filter (where m.direction = 'out') as last_out
    from public.whatsapp_messages m
    where m.sent_at > now() - interval '4 days'
    group by m.customer_wa_id
  ),
  waiting as (
    select w.customer_wa_id,
           min(m.sent_at) as first_in,
           (array_agg(m.body order by m.sent_at desc))[1] as last_body,
           (array_agg(m.customer_name order by m.sent_at desc))[1] as name,
           count(*) as messages
    from wa w
    join public.whatsapp_messages m on m.customer_wa_id = w.customer_wa_id and m.direction = 'in'
      and m.sent_at > coalesce(w.last_out, '-infinity'::timestamptz)
    group by w.customer_wa_id
  )
  select 'wa:' || w.customer_wa_id || ':' || floor(extract(epoch from w.first_in))::bigint,
         'whatsapp_waiting',
         coalesce(nullif(trim(w.name), ''), '+' || w.customer_wa_id) || ' ناطرة رد على واتساب',
         left(coalesce(nullif(trim(w.last_body), ''), 'رسالة بلا نص (صورة أو صوت)'), 300)
           || case when w.messages > 1 then ' (' || w.messages || ' رسائل)' else '' end,
         w.first_in, w.customer_wa_id, nullif(trim(w.name), ''), null::uuid, null::text
  from waiting w
  where w.first_in < now() - interval '3 hours' and w.first_in > now() - interval '3 days'

  union all

  select 'no_tailor:' || o.id || ':' || t.target,
         'no_tailor',
         'الطلب ' || o.order_number || ' ما إله خياط',
         case when t.target = r.today then 'اليوم موعد ' else 'بكرا موعد ' end
           || case when t.target = o.proof_delivery_date then 'البروفا' else 'التسليم' end
           || coalesce(' · ' || nullif(trim(o.client_name), ''), '')
           || case when o.cutter_id is null then ' · ولسا ما انقص' else '' end,
         (t.target::timestamp at time zone 'Asia/Riyadh'),
         o.client_phone, nullif(trim(o.client_name), ''), o.id, o.order_number
  from public.orders o
  cross join riyadh r
  cross join lateral (
    select least(
      case when o.proof_delivery_date between r.today and r.today + 1 then o.proof_delivery_date end,
      case when o.customer_due_date between r.today and r.today + 1 then o.customer_due_date end
    ) as target
  ) t
  where o.deleted_at is null
    and o.status in ('pending', 'in_progress')
    and o.worker_id is null
    and not coalesce(o.is_pre_booking, false)
    and t.target is not null

  union all

  -- مراقب الجودة: اختبارات تنتظر، بروفات لم تُعلَّم جاهزة، وإشارات «تمشية»
  select q.alert_key, q.alert_type, q.title, q.body, q.since, q.phone, q.customer_name, q.order_id, q.order_number
  from public.quality_alert_candidates_safe() q

  union all

  -- كمبيوتر الذكاء الاصطناعي طافي: صور الفساتين ما بتنرسم (17 ديسمبر 2026)
  select 'ai:bridge_off:' || to_char(now() at time zone 'Asia/Riyadh', 'YYYY-MM-DD'),
         'quality_test_waiting',
         case when d.n > 0
           then 'الكمبيوتر طافي و' || d.n || case when d.n = 1 then ' صورة فستان ناطرة بالدور' else ' صور فساتين ناطرة بالدور' end
           else 'كمبيوتر الذكاء الاصطناعي طافي' end,
         left('شغّل الكمبيوتر (برنامج الجسر): صور الفساتين للطلبات الجديدة ما بتنرسم وهو طافي، وبتستنى بالدور لحتى يشتغل.'
           || coalesce(' الطلبات: ' || d.orders, ''), 900),
         coalesce(b.last_seen, now()), null::text, null::text, null::uuid, null::text
  from (select max(s.last_seen) as last_seen from public.ai_bridge_status s where s.id = 'main') b
  cross join (
    select count(*)::integer as n, string_agg(distinct o.order_number, '، ') as orders
    from public.ai_dress_jobs j
    left join public.orders o on o.id = j.order_id
    where j.status = 'pending' and j.stage = 'queued'
  ) d
  where coalesce(b.last_seen, '-infinity'::timestamptz) < now() - interval '15 minutes'
    and (d.n > 0 or extract(hour from now() at time zone 'Asia/Riyadh') >= 16)
$function$;

revoke all on function public.assistant_alert_candidates() from public, anon, authenticated;
