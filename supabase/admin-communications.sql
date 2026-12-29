-- Apply after the original sh_email migrations and the admin directory review migration.
-- No existing permissions, subscriptions, jobs, or automation enablement are changed.
begin;
alter table public.sh_email_templates
  add column if not exists language text not null default 'en' check (language in ('en','es')),
  add column if not exists preset_key text,
  add column if not exists button_label text not null default '',
  add column if not exists button_url text not null default '';
create unique index if not exists sh_email_preset_language on public.sh_email_templates(preset_key,language);

alter table public.sh_email_jobs
  add column if not exists batch_id uuid,
  add column if not exists template_id uuid references public.sh_email_templates(id) on delete set null,
  add column if not exists language text not null default 'en' check (language in ('en','es')),
  add column if not exists branded boolean not null default false,
  add column if not exists newsletter boolean not null default false,
  add column if not exists button_label text not null default '',
  add column if not exists button_url text not null default '';
create index if not exists sh_email_jobs_created on public.sh_email_jobs(created_at desc,id);
create index if not exists sh_email_jobs_status_created on public.sh_email_jobs(status,created_at desc);
create index if not exists sh_email_jobs_subscriber on public.sh_email_jobs(recipient) where newsletter and status in ('draft','review','queued');

-- Consent is independent of address book membership and ordinary transactions.
create table if not exists public.sh_email_subscribers (
  email text primary key check (email=lower(btrim(email)) and length(email) between 3 and 320),
  name text not null default '',
  source text not null default '',
  status text not null default 'subscribed' check (status in ('subscribed','unsubscribed','bounced')),
  unsubscribe_token uuid not null unique default gen_random_uuid(),
  recorded_by uuid references auth.users(id) on delete set null,
  consented_at timestamptz not null default now(),
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sh_email_subscriber_status on public.sh_email_subscribers(status,email);
alter table public.sh_email_subscribers enable row level security;
revoke all on public.sh_email_subscribers from public,anon,authenticated;
grant all on public.sh_email_subscribers to service_role;

-- Keep tokens server-side. Only the delivery worker embeds them in a recipient's copy.
create or replace function public.sh_email_recipient_policy(p_emails text[])
returns table(email text, blocked boolean, subscribed boolean, unsubscribe_token uuid)
language sql stable security invoker set search_path='' as $$
  select e.address,
    coalesce(s.status='bounced',false) or exists (
      select 1 from public.admin_directory_reviews r
      where lower(trim(r.email))=e.address and r.disposition in ('spam','disabled','deleted')
    ),
    coalesce(s.status='subscribed',false),
    case when s.status='subscribed' then s.unsubscribe_token end
  from unnest(p_emails) as e(address)
  left join public.sh_email_subscribers s on s.email=e.address
$$;
revoke all on function public.sh_email_recipient_policy(text[]) from public,anon,authenticated;
grant execute on function public.sh_email_recipient_policy(text[]) to service_role;

-- Cancel pending campaigns on opt-out even when a later opt-in precedes delivery.
create or replace function public.sh_email_stop_newsletters()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.status <> 'subscribed' and new.status is distinct from old.status then
    update public.sh_email_jobs set status='cancelled',error='Subscription no longer active',updated_at=now()
    where newsletter and recipient=new.email and status in ('draft','review','queued');
  end if;
  return new;
end $$;
revoke all on function public.sh_email_stop_newsletters() from public,anon,authenticated;
grant execute on function public.sh_email_stop_newsletters() to service_role;
drop trigger if exists sh_email_stop_newsletters on public.sh_email_subscribers;
create trigger sh_email_stop_newsletters after update of status on public.sh_email_subscribers
for each row execute function public.sh_email_stop_newsletters();
notify pgrst,'reload schema';
commit;
