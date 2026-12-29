-- Personal template organization; the authenticated admin edge function owns access.
create table if not exists public.sh_email_library_preferences (
 user_id uuid primary key references auth.users(id) on delete cascade,
 preferences jsonb not null default '{}'::jsonb,
 revision bigint not null default 1 check (revision > 0),
 updated_at timestamptz not null default now(),
 constraint sh_email_library_preferences_object check (jsonb_typeof(preferences)='object' and octet_length(preferences::text)<=65536)
);
alter table public.sh_email_library_preferences enable row level security;
revoke all on public.sh_email_library_preferences from public, anon, authenticated;
grant select,insert,update on public.sh_email_library_preferences to service_role;
