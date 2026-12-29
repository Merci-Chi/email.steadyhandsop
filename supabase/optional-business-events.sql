-- Optional, after admin-communications.sql and the admin directory migrations.
-- No triggers on operational tables. This poller never activates rules, sends mail,
-- reads notes or message bodies, changes bookings, or backfills old activity.
-- The existing worker remains responsible for approvals, delays and delivery.
begin;

create table if not exists public.sh_email_business_seen (
  kind text not null,
  source_id uuid not null,
  observed_at timestamptz not null default now(),
  primary key(kind,source_id)
);
alter table public.sh_email_business_seen enable row level security;
revoke all on public.sh_email_business_seen from public,anon,authenticated;
grant select,insert on public.sh_email_business_seen to service_role;

-- Seed IDs only. Later edits to an already-live site or confirmed booking must
-- not manufacture an initial confirmation after a rule is enabled.
do $$
begin
  insert into public.sh_email_business_seen(kind,source_id)
  values('installed','00000000-0000-0000-0000-000000000000') on conflict do nothing;
  if found then
    insert into public.sh_email_business_seen(kind,source_id)
    select 'booking_confirmed',id from public.sh_consultation_bookings where status='confirmed'
    union all
    select 'project_completed',id from public.portal_website_projects where status='live'
    on conflict do nothing;
  end if;
end $$;

-- A single snapshot also lets us withdraw undelivered messages when the source
-- is cancelled, the recipient changes, or the appointment is rescheduled.
-- Business dates follow the admin booking calendar in America/Los_Angeles.
create or replace function public.sh_email_business_sources()
returns table(kind text,source_id uuid,occurred_at timestamptz,recipient text,variables jsonb)
language sql stable security definer set search_path='' as $$
-- BEGIN fixture sources
with appointments as (
  select b.id,b.updated_at,b.start_at,b.confirmation_email_sent_at,lower(trim(b.customer_email)) as contact,
    ((b.start_at at time zone 'America/Los_Angeles')::date - 1 + time '09:00') at time zone 'America/Los_Angeles' as reminder_at
  from public.sh_consultation_bookings b
  where b.status='confirmed' and b.start_at>now()
), sources as (
  select 'request_received'::text as kind,q.id as source_id,q.created_at as occurred_at,
         q.user_id,lower(trim(q.preferred_contact_value)) as contact,null::timestamptz as slot
  from public.portal_service_requests q
  where q.status='submitted' and q.deleted_at is null
   and (q.preferred_contact_method is null or q.preferred_contact_method='email')
  union all
  select 'project_completed',p.id,p.updated_at,p.user_id,null,null
  from public.portal_website_projects p where p.status='live'
  union all
  select 'booking_confirmed',b.id,b.updated_at,null,b.contact,b.start_at
  from appointments b where b.confirmation_email_sent_at is null
  union all
  select 'appointment_tomorrow',b.id,b.reminder_at,null,b.contact,b.start_at
  from appointments b where b.updated_at<=b.reminder_at and b.reminder_at<=now()
), contacts as (
  select s.kind,s.source_id,s.occurred_at,s.slot,lower(trim(u.email)) as recipient,
    coalesce(substring(trim(p.full_name) from '^[[:alpha:]][[:alpha:]''-]{0,39}'),'there') as first_name,
    count(*) over(partition by s.kind,s.source_id) as matches
  from sources s
  join auth.users u on
    (s.user_id=u.id or (s.user_id is null and s.kind in ('booking_confirmed','appointment_tomorrow')
      and s.contact=lower(trim(u.email))))
  join public.portal_profiles p on p.user_id=u.id
  where u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=now())
    and (s.contact is null or s.contact=lower(trim(u.email)))
    and length(trim(u.email))<=320 and trim(u.email) ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+\.[^[:space:]@<>,;]+$'
    and not exists (select 1 from public.admin_directory_reviews d
        where (d.user_id=u.id or d.email=lower(trim(u.email))) and d.disposition in ('disabled','spam','deleted'))
    and not exists (select 1 from public.sh_email_subscribers n where n.email=lower(trim(u.email)) and n.status='bounced')
)
select c.kind,c.source_id,c.occurred_at,c.recipient,
  jsonb_strip_nulls(jsonb_build_object('first_name',c.first_name,
    'appointment_date',to_char(c.slot at time zone 'America/Los_Angeles','YYYY-MM-DD HH24:MI')||' Pacific')) as variables
from contacts c where c.matches=1
-- END fixture sources
$$;
revoke all on function public.sh_email_business_sources() from public,anon,authenticated;
grant execute on function public.sh_email_business_sources() to service_role;

create or replace function public.sh_email_collect_business_events()
returns integer language plpgsql security definer set search_path='' set lock_timeout='250ms' as $$
declare
  installed_at timestamptz;
  written int;
begin
  if not pg_try_advisory_xact_lock(1867493154,20261229) then return 0; end if;
  select observed_at into strict installed_at from public.sh_email_business_seen where kind='installed';

  -- Stop waiting event jobs for a withdrawn request, cancelled booking or
  -- changed address. Never touch SMTP attempts, manual jobs or other producers.
  with stale as (
    select e.id from public.sh_email_events e
    where e.source='steadyhands.portal.v1'
      and (e.processed_at is null or exists (
        select 1 from public.sh_email_jobs j
        where j.dedupe_key=j.automation_id::text||':event:'||e.id::text
          and j.status in ('queued','review','draft')
      ))
      and not exists(
        select 1 from public.sh_email_business_sources() s
        where s.kind=e.event_type and e.external_id=s.source_id::text||':'||s.kind||':'||e.mailbox_email
         and s.recipient=e.recipient and (s.variables->>'appointment_date') is not distinct from (e.variables->>'appointment_date')
      )
  ), close_events as (
    update public.sh_email_events e set processed_at=now()
    where e.id in (select id from stale) and e.processed_at is null
  )
  update public.sh_email_jobs j set status='cancelled',error='The linked request or appointment changed.',updated_at=now()
  from stale s where j.dedupe_key=j.automation_id::text||':event:'||s.id::text
    and j.status in ('queued','review','draft');

  -- Consume each edge once, even if no matching rule exists. Never catch up
  -- stale activity after outages or send old events on manual rule activation.
  with sources as materialized (
    select * from public.sh_email_business_sources()
    where occurred_at>=greatest(installed_at,now()-interval '15 minutes') and occurred_at<=now()
  ), first_seen as (
    insert into public.sh_email_business_seen(kind,source_id)
    select kind,source_id from sources on conflict do nothing returning kind,source_id
  )
  insert into public.sh_email_events(source,external_id,event_type,recipient,mailbox_email,variables,created_at)
-- BEGIN fixture rules
  select distinct 'steadyhands.portal.v1',s.source_id::text||':'||s.kind||':'||a.mailbox_email,
    s.kind,s.recipient,a.mailbox_email,s.variables,s.occurred_at
  from sources s join first_seen f on f.source_id=s.source_id and f.kind=s.kind
  join public.sh_email_automations a on a.event_type=s.kind and a.trigger_type='event'
    and a.enabled and not a.archived and a.enabled_at<=s.occurred_at
    and (a.starts_at is null or a.starts_at<=s.occurred_at)
    and (a.ends_at is null or a.ends_at>now())
  join public.sh_email_templates t on t.id=a.template_id and not t.archived
    and lower(t.category) not in ('authentication','marketing')
  join public.sh_email_mailboxes m on m.email=a.mailbox_email and m.active
  join public.sh_email_mail_access x on x.user_id=a.created_by and x.role='admin' and x.active
  join public.team_permissions p on p.user_id=a.created_by and p.role='ADMIN' and p.active
-- END fixture rules
  on conflict(source,external_id) do nothing;
  get diagnostics written=row_count;
  return written;
end $$;
revoke all on function public.sh_email_collect_business_events() from public,anon,authenticated;
grant execute on function public.sh_email_collect_business_events() to service_role;

-- The job runs separately from writes and separately from the delivery worker.
-- To pause just this adapter, disable this named job in Supabase Cron.
do $$
begin
  if not exists (select 1 from cron.job where jobname='sh-email-business-events') then
    perform cron.schedule('sh-email-business-events','* * * * *','select public.sh_email_collect_business_events()');
  end if;
end $$;
commit;
