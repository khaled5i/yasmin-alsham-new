-- إشعارات ميسر الإخبارية (balance_transferred = تحويل رصيد المتجر لحساب المؤسسة البنكي)
-- ليست دفعات زبائن، فلا تُحجر ولا تطلع تنبيه «دفعة محجورة» في مركز الإشعارات.
-- تُحفظ في السجل كما وصلت (للرجوع إليها) بحالة 'ignored'.
--
--   • fabric_store_note_event_ignored — يعلّم حدثاً محفوظاً «تم تجاهله» مع السبب.
--   • تصحيح لمرة واحدة: أحداث balance_transferred المحجورة سابقاً ⇒ ignored.

create or replace function public.fabric_store_note_event_ignored(
  p_event_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  update public.fabric_store_payment_events
  set processing_status = 'ignored',
      processed_at = now(),
      last_error = left(coalesce(p_reason, 'ignored'), 1000)
  where id = p_event_id
    and processing_status in ('received', 'processing', 'failed')
  returning processing_status into v_status;

  return jsonb_build_object('status', coalesce(v_status, 'unchanged'));
end;
$$;

revoke all on function public.fabric_store_note_event_ignored(uuid, text) from public, anon, authenticated;
grant execute on function public.fabric_store_note_event_ignored(uuid, text) to service_role;

update public.fabric_store_payment_events
set processing_status = 'ignored',
    processed_at = now(),
    last_error = 'balance transfer to the bank account (informational, not a customer payment)'
where event_type = 'balance_transferred'
  and processing_status = 'quarantined';
