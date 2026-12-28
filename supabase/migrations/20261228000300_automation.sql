-- Add strictly isolated capabilities; no live records, users, providers or jobs seeded.
begin;
alter table public.sh_email_mailboxes add column display_name text not null default '', add column provider text not null default 'hostinger', add column connection_status text not null default 'unverified', add column checked_at timestamptz;
alter table public.sh_email_mailboxes add constraint sh_email_domain_check check (email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@steadyhandsop\.com$');
create table public.sh_email_templates (
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 120),
 category text not null default 'General', subject text not null check(length(subject)<=500), body text not null check(length(body)<=100000),
 created_by uuid references auth.users(id) on delete set null, archived boolean not null default false, updated_at timestamptz not null default now()
);
create table public.sh_email_automations (
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 120),
 mailbox_email text not null references public.sh_email_mailboxes(email),
 template_id uuid not null references public.sh_email_templates(id),
 trigger_type text not null check(trigger_type in ('incoming','event','followup','scheduled','recurring')),
 event_type text not null default '', sender_match text not null default '', subject_match text not null default '',
 delay_minutes integer not null default 0 check(delay_minutes between 0 and 525600),
 delivery_mode text not null default 'review' check(delivery_mode in ('auto','review','draft')),
 cooldown_hours integer not null default 24 check(cooldown_hours between 1 and 8760),
 outside_hours boolean not null default false, business_start integer not null default 9 check(business_start between 0 and 23),
 business_end integer not null default 17 check(business_end between 1 and 24),
 timezone text not null default 'America/Los_Angeles', starts_at timestamptz, ends_at timestamptz,
 recipient text not null default '', next_run_at timestamptz, recurrence_minutes integer not null default 1440 check(recurrence_minutes>=60),
 enabled boolean not null default false, archived boolean not null default false, enabled_at timestamptz not null default now(),
 created_by uuid not null references auth.users(id), updated_at timestamptz not null default now()
);
create table public.sh_email_jobs (
 id uuid primary key default gen_random_uuid(), automation_id uuid references public.sh_email_automations(id) on delete set null,
 owner_id uuid not null references auth.users(id), mailbox_email text not null references public.sh_email_mailboxes(email),
 recipient text not null, cc text not null default '', bcc text not null default '',
 subject text not null default '', body text not null default '', html text not null default '', attachments jsonb not null default '[]',
 in_reply_to text not null default '', auto_reply boolean not null default false,
 status text not null default 'review' check(status in ('review','draft','queued','sending','sent','failed','uncertain','cancelled')),
 due_at timestamptz not null default now(), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 lease_until timestamptz, error text, provider_id text, dedupe_key text unique
);
create index sh_email_jobs_due on public.sh_email_jobs(due_at) where status='queued';
create index sh_email_jobs_rule_recipient on public.sh_email_jobs(automation_id,recipient,created_at desc);
create table public.sh_email_events (
 id uuid primary key default gen_random_uuid(), source text not null, external_id text not null,
 event_type text not null, recipient text not null, mailbox_email text not null references public.sh_email_mailboxes(email),
 variables jsonb not null default '{}', created_at timestamptz not null default now(), processed_at timestamptz,
 unique(source,external_id)
);
create table public.sh_email_sync_state (
 mailbox_email text primary key references public.sh_email_mailboxes(email), uidvalidity text not null, last_uid bigint not null default 0,
 checked_at timestamptz not null default now()
);
create table public.sh_email_worker_lock (id boolean primary key check(id), token uuid not null, expires_at timestamptz not null);
create table public.sh_email_automation_runs (
 id uuid primary key default gen_random_uuid(), automation_id uuid references public.sh_email_automations(id) on delete set null,
 job_id uuid references public.sh_email_jobs(id) on delete set null, event_key text not null, outcome text not null,
 created_at timestamptz not null default now(), unique(automation_id,event_key)
);
create table public.sh_email_delivery_logs (
 id uuid primary key default gen_random_uuid(), job_id uuid not null references public.sh_email_jobs(id), status text not null,
 detail text, created_at timestamptz not null default now()
);
do $$
declare t text;
begin
 foreach t in array array['sh_email_templates','sh_email_automations','sh_email_jobs','sh_email_events','sh_email_sync_state','sh_email_worker_lock','sh_email_automation_runs','sh_email_delivery_logs'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;
-- Worker uses a single protected lease to prevent overlapping scans.
create function public.sh_email_acquire_worker(p_token uuid) returns boolean language sql security invoker set search_path='' as $$
 with t as (insert into public.sh_email_worker_lock(id,token,expires_at) values(true,p_token,now()+interval '4 minutes')
 on conflict (id) do update set token=excluded.token,expires_at=excluded.expires_at
 where public.sh_email_worker_lock.expires_at<now() returning 1) select exists(select 1 from t);
$$;
create function public.sh_email_claim_job() returns setof public.sh_email_jobs language sql security invoker set search_path='' as $$
 update public.sh_email_jobs set status='sending',lease_until=now()+interval '4 minutes',updated_at=now()
 where id=(select id from public.sh_email_jobs where status='queued' and due_at<=now() order by due_at for update skip locked limit 1)
 returning *;
$$;
revoke all on function public.sh_email_acquire_worker(uuid), public.sh_email_claim_job() from public,anon,authenticated;
grant execute on function public.sh_email_acquire_worker(uuid), public.sh_email_claim_job() to service_role;
-- Explicitly isolated signature asset bucket. Only published signature images are public.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('sh-email-signatures','sh-email-signatures',true,5242880,array['image/png','image/jpeg','image/gif','image/webp']) on conflict(id) do nothing;
create policy "SH email signature owner select" on storage.objects for select to authenticated using(bucket_id='sh-email-signatures' and (storage.foldername(name))[1]=(select auth.uid())::text and exists(select 1 from public.sh_email_mail_access a where a.user_id=(select auth.uid()) and a.active));
create policy "SH email signature owner insert" on storage.objects for insert to authenticated with check(bucket_id='sh-email-signatures' and (storage.foldername(name))[1]=(select auth.uid())::text and exists(select 1 from public.sh_email_mail_access a where a.user_id=(select auth.uid()) and a.active));
create policy "SH email signature owner delete" on storage.objects for delete to authenticated using(bucket_id='sh-email-signatures' and (storage.foldername(name))[1]=(select auth.uid())::text and exists(select 1 from public.sh_email_mail_access a where a.user_id=(select auth.uid()) and a.active));
commit;
