-- Separate private notification high-water state from the foreground mailbox cache.
create table if not exists public.sh_email_private_push_state (
  mailbox_email text primary key,
  uidvalidity bigint not null check (uidvalidity > 0),
  uidnext bigint not null check (uidnext > 0),
  updated_at timestamptz not null default now()
);
alter table public.sh_email_private_push_state enable row level security;
revoke all on public.sh_email_private_push_state from public, anon, authenticated;
grant all on public.sh_email_private_push_state to service_role;
