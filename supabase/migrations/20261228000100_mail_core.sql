-- New isolated email schema. No customer data copied. Run once, on the intended project only.

begin;

create table public.sh_email_mail_access (
  "id" uuid not null default gen_random_uuid(),
  "user_id" uuid not null,
  "mailbox_email" text not null,
  "active" boolean not null default true,
  "created_at" timestamp with time zone not null default now(),
  "role" text not null default 'user'::text,
  constraint sh_email_mail_access_pkey PRIMARY KEY (id),
  constraint sh_email_mail_access_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint sh_email_mail_access_user_id_mailbox_email_key UNIQUE (user_id, mailbox_email)
);

alter table public.sh_email_mail_access enable row level security;

revoke all on public.sh_email_mail_access from public, anon, authenticated;

grant all on public.sh_email_mail_access to service_role;

grant select on public.sh_email_mail_access to authenticated;

CREATE UNIQUE INDEX sh_email_mail_access_user_id_key ON public.sh_email_mail_access USING btree (user_id);

create table public.sh_email_mailbox_permissions (
  "id" uuid not null default gen_random_uuid(),
  "user_id" uuid not null,
  "mailbox_email" text not null,
  "created_at" timestamp with time zone not null default now(),
  constraint sh_email_mailbox_permissions_pkey PRIMARY KEY (id),
  constraint sh_email_mailbox_permissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint sh_email_mailbox_permissions_user_id_mailbox_email_key UNIQUE (user_id, mailbox_email)
);

alter table public.sh_email_mailbox_permissions enable row level security;

revoke all on public.sh_email_mailbox_permissions from public, anon, authenticated;

grant all on public.sh_email_mailbox_permissions to service_role;

grant select on public.sh_email_mailbox_permissions to authenticated;

CREATE UNIQUE INDEX sh_email_mailbox_permissions_user_mailbox_key ON public.sh_email_mailbox_permissions USING btree (user_id, mailbox_email);

create table public.sh_email_snoozed_mail (
  "id" uuid not null default gen_random_uuid(),
  "user_id" uuid not null,
  "mailbox_email" text not null,
  "folder" text not null default 'Inbox'::text,
  "uid" text not null,
  "subject" text not null default ''::text,
  "sender" text not null default ''::text,
  "snooze_until" timestamp with time zone not null,
  "created_at" timestamp with time zone not null default now(),
  constraint sh_email_snoozed_mail_pkey PRIMARY KEY (id),
  constraint sh_email_snoozed_mail_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint sh_email_snoozed_mail_user_id_mailbox_email_folder_uid_key UNIQUE (user_id, mailbox_email, folder, uid)
);

alter table public.sh_email_snoozed_mail enable row level security;

revoke all on public.sh_email_snoozed_mail from public, anon, authenticated;

grant all on public.sh_email_snoozed_mail to service_role;

grant select,insert,update,delete on public.sh_email_snoozed_mail to authenticated;

CREATE INDEX sh_email_snoozed_mail_user_until_idx ON public.sh_email_snoozed_mail USING btree (user_id, snooze_until);

create table public.sh_email_mail_rules (
  "id" uuid not null default gen_random_uuid(),
  "user_id" uuid not null,
  "mailbox_email" text,
  "name" text not null,
  "enabled" boolean not null default true,
  "field" text not null,
  "operator" text not null default 'contains'::text,
  "match_value" text not null,
  "action" text not null,
  "created_at" timestamp with time zone not null default now(),
  "updated_at" timestamp with time zone not null default now(),
  constraint sh_email_mail_rules_action_check CHECK ((action = ANY (ARRAY['mark_read'::text, 'star'::text, 'archive'::text, 'junk'::text]))),
  constraint sh_email_mail_rules_field_check CHECK ((field = ANY (ARRAY['sender'::text, 'subject'::text]))),
  constraint sh_email_mail_rules_operator_check CHECK ((operator = ANY (ARRAY['contains'::text, 'equals'::text]))),
  constraint sh_email_mail_rules_pkey PRIMARY KEY (id),
  constraint sh_email_mail_rules_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

alter table public.sh_email_mail_rules enable row level security;

revoke all on public.sh_email_mail_rules from public, anon, authenticated;

grant all on public.sh_email_mail_rules to service_role;

grant select,insert,update,delete on public.sh_email_mail_rules to authenticated;

CREATE INDEX sh_email_mail_rules_user_enabled_idx ON public.sh_email_mail_rules USING btree (user_id, enabled);

create table public.sh_email_mailboxes (
  "id" uuid not null default gen_random_uuid(),
  "email" text not null,
  "active" boolean not null default true,
  "created_at" timestamp with time zone not null default now(),
  constraint sh_email_mailboxes_email_key UNIQUE (email),
  constraint sh_email_mailboxes_pkey PRIMARY KEY (id)
);

alter table public.sh_email_mailboxes enable row level security;

revoke all on public.sh_email_mailboxes from public, anon, authenticated;

grant all on public.sh_email_mailboxes to service_role;

grant select on public.sh_email_mailboxes to authenticated;

create table public.sh_email_push_subscriptions (
  "id" uuid not null default gen_random_uuid(),
  "user_id" uuid not null,
  "endpoint" text not null,
  "p256dh" text not null,
  "auth" text not null,
  "user_agent" text not null default ''::text,
  "created_at" timestamp with time zone not null default now(),
  "updated_at" timestamp with time zone not null default now(),
  constraint sh_email_push_subscriptions_endpoint_key UNIQUE (endpoint),
  constraint sh_email_push_subscriptions_pkey PRIMARY KEY (id),
  constraint sh_email_push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

alter table public.sh_email_push_subscriptions enable row level security;

revoke all on public.sh_email_push_subscriptions from public, anon, authenticated;

grant all on public.sh_email_push_subscriptions to service_role;

CREATE INDEX sh_email_push_subscriptions_user_id_idx ON public.sh_email_push_subscriptions USING btree (user_id);

create table public.sh_email_push_mail_state (
  "mailbox_email" text not null,
  "last_uid" bigint not null default 0,
  "updated_at" timestamp with time zone not null default now(),
  "unread_count" integer not null default 0,
  "last_synced_at" timestamp with time zone,
  constraint sh_email_push_mail_state_pkey PRIMARY KEY (mailbox_email)
);

alter table public.sh_email_push_mail_state enable row level security;

revoke all on public.sh_email_push_mail_state from public, anon, authenticated;

grant all on public.sh_email_push_mail_state to service_role;

create table public.sh_email_mail_cache (
  "mailbox_email" text not null,
  "folder" text not null default 'Inbox'::text,
  "uid" bigint not null,
  "sender" text not null default ''::text,
  "from_email" text not null default ''::text,
  "to_email" text not null default ''::text,
  "cc" text not null default ''::text,
  "subject" text not null default ''::text,
  "date_text" text not null default ''::text,
  "message_date" timestamp with time zone,
  "message_id" text not null default ''::text,
  "snippet" text not null default ''::text,
  "seen" boolean not null default false,
  "flagged" boolean not null default false,
  "has_attachments" boolean not null default false,
  "updated_at" timestamp with time zone not null default now(),
  "hostinger_synced_at" timestamp with time zone,
  constraint sh_email_mail_cache_pkey PRIMARY KEY (mailbox_email, folder, uid)
);

alter table public.sh_email_mail_cache enable row level security;

revoke all on public.sh_email_mail_cache from public, anon, authenticated;

grant all on public.sh_email_mail_cache to service_role;

CREATE INDEX sh_email_mail_cache_mailbox_folder_date_idx ON public.sh_email_mail_cache USING btree (mailbox_email, folder, message_date DESC NULLS LAST, uid DESC);

CREATE INDEX sh_email_mail_cache_folder_date_idx ON public.sh_email_mail_cache USING btree (folder, message_date DESC NULLS LAST, uid DESC);

CREATE INDEX sh_email_mail_cache_flagged_idx ON public.sh_email_mail_cache USING btree (mailbox_email, flagged, message_date DESC NULLS LAST);

create table public.sh_email_message_body_cache (
  "mailbox_email" text not null,
  "folder" text not null default 'Inbox'::text,
  "uid" bigint not null,
  "payload" jsonb not null default '{}'::jsonb,
  "updated_at" timestamp with time zone not null default now(),
  constraint sh_email_message_body_cache_pkey PRIMARY KEY (mailbox_email, folder, uid)
);

alter table public.sh_email_message_body_cache enable row level security;

revoke all on public.sh_email_message_body_cache from public, anon, authenticated;

grant all on public.sh_email_message_body_cache to service_role;

CREATE INDEX sh_email_message_body_cache_updated_idx ON public.sh_email_message_body_cache USING btree (updated_at DESC);

create table public.sh_email_user_signatures (
  "id" uuid not null default gen_random_uuid(),
  "user_id" uuid not null,
  "name" text not null,
  "content_html" text not null default ''::text,
  "content_text" text not null default ''::text,
  "design" jsonb not null default '{}'::jsonb,
  "is_default_new" boolean not null default false,
  "is_default_reply" boolean not null default false,
  "created_at" timestamp with time zone not null default now(),
  "updated_at" timestamp with time zone not null default now(),
  constraint sh_email_signature_design_object CHECK ((jsonb_typeof(design) = 'object'::text)),
  constraint sh_email_signature_html_length CHECK ((char_length(content_html) <= 100000)),
  constraint sh_email_signature_text_length CHECK ((char_length(content_text) <= 15000)),
  constraint sh_email_user_signatures_name_check CHECK (((char_length(TRIM(BOTH FROM name)) >= 1) AND (char_length(TRIM(BOTH FROM name)) <= 100))),
  constraint sh_email_user_signatures_pkey PRIMARY KEY (id),
  constraint sh_email_user_signatures_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint sh_email_user_signatures_user_id_name_key UNIQUE (user_id, name)
);

alter table public.sh_email_user_signatures enable row level security;

revoke all on public.sh_email_user_signatures from public, anon, authenticated;

grant all on public.sh_email_user_signatures to service_role;

grant select,insert,update,delete on public.sh_email_user_signatures to authenticated;

CREATE UNIQUE INDEX sh_email_sig_one_default_new ON public.sh_email_user_signatures USING btree (user_id) WHERE is_default_new;

CREATE UNIQUE INDEX sh_email_sig_one_default_reply ON public.sh_email_user_signatures USING btree (user_id) WHERE is_default_reply;

CREATE INDEX sh_email_sig_owner_idx ON public.sh_email_user_signatures USING btree (user_id, created_at);

create table public.sh_email_email_draft_versions (
  "version_id" uuid not null,
  "draft_id" uuid not null,
  "user_id" uuid not null,
  "mailbox_email" text not null,
  "status" text not null,
  "saved_at" timestamp with time zone not null,
  "payload" jsonb not null,
  "received_at" timestamp with time zone not null default now(),
  constraint sh_email_email_draft_versions_mailbox_email_check CHECK ((mailbox_email ~* '^[^@]+@steadyhandsop\.com$'::text)),
  constraint sh_email_email_draft_versions_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
  constraint sh_email_email_draft_versions_pkey PRIMARY KEY (version_id),
  constraint sh_email_email_draft_versions_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'queued'::text, 'sending'::text, 'delivery_unknown'::text, 'sent'::text, 'discarded'::text]))),
  constraint sh_email_email_draft_versions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

alter table public.sh_email_email_draft_versions enable row level security;

revoke all on public.sh_email_email_draft_versions from public, anon, authenticated;

grant all on public.sh_email_email_draft_versions to service_role;

grant select,insert on public.sh_email_email_draft_versions to authenticated;

CREATE INDEX sh_email_draft_versions_owner_latest ON public.sh_email_email_draft_versions USING btree (user_id, draft_id, saved_at DESC, received_at DESC);

create table public.sh_email_email_draft_attachment_chunks (
  "user_id" uuid not null,
  "attachment_id" uuid not null,
  "part" integer not null,
  "base64" text not null,
  "created_at" timestamp with time zone not null default now(),
  constraint sh_email_email_draft_attachment_chunks_base64_check CHECK ((length(base64) <= 262144)),
  constraint sh_email_email_draft_attachment_chunks_part_check CHECK (((part >= 0) AND (part < 128))),
  constraint sh_email_email_draft_attachment_chunks_pkey PRIMARY KEY (user_id, attachment_id, part),
  constraint sh_email_email_draft_attachment_chunks_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

alter table public.sh_email_email_draft_attachment_chunks enable row level security;

revoke all on public.sh_email_email_draft_attachment_chunks from public, anon, authenticated;

grant all on public.sh_email_email_draft_attachment_chunks to service_role;

grant select,insert on public.sh_email_email_draft_attachment_chunks to authenticated;

create table public.sh_email_email_send_attempts (
  "attempt_id" uuid not null,
  "user_id" uuid not null,
  "mailbox_email" text not null,
  "draft_id" uuid,
  "status" text not null,
  "payload" jsonb not null,
  "message_id" text not null,
  "sent_cached" boolean not null default false,
  "sent_saved" boolean not null default false,
  "created_at" timestamp with time zone not null default now(),
  "updated_at" timestamp with time zone not null default now(),
  "accepted_at" timestamp with time zone,
  "raw_mime" text,
  "failure_code" text,
  "failure_smtp_status" smallint,
  constraint sh_email_email_send_attempts_pkey PRIMARY KEY (attempt_id),
  constraint sh_email_email_send_attempts_status_check CHECK ((status = ANY (ARRAY['connecting'::text, 'transmitting'::text, 'accepted'::text, 'rejected'::text, 'delivery_unknown'::text, 'failed_before_data'::text]))),
  constraint sh_email_email_send_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

alter table public.sh_email_email_send_attempts enable row level security;

revoke all on public.sh_email_email_send_attempts from public, anon, authenticated;

grant all on public.sh_email_email_send_attempts to service_role;

CREATE INDEX sh_email_send_attempts_lookup ON public.sh_email_email_send_attempts USING btree (user_id, mailbox_email, created_at DESC);

CREATE UNIQUE INDEX sh_email_send_attempts_one_per_draft ON public.sh_email_email_send_attempts USING btree (user_id, draft_id) WHERE ((draft_id IS NOT NULL) AND (status = ANY (ARRAY['connecting'::text, 'transmitting'::text, 'accepted'::text, 'delivery_unknown'::text])));

create table public.sh_email_imap_draft_sync (
  "user_id" uuid not null,
  "draft_id" uuid not null,
  "mailbox_email" text not null,
  "synced_version" uuid,
  "mirror_message_id" text,
  "mirror_hash" text,
  "lock_token" uuid,
  "lock_until" timestamp with time zone,
  "updated_at" timestamp with time zone not null default now(),
  constraint sh_email_imap_draft_sync_pkey PRIMARY KEY (user_id, draft_id, mailbox_email),
  constraint sh_email_imap_draft_sync_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

alter table public.sh_email_imap_draft_sync enable row level security;

revoke all on public.sh_email_imap_draft_sync from public, anon, authenticated;

grant all on public.sh_email_imap_draft_sync to service_role;

create policy "Users can view their own mailbox access" on public.sh_email_mail_access for SELECT to authenticated using ((auth.uid() = user_id));

create policy "users can read own mailbox permissions" on public.sh_email_mailbox_permissions for SELECT to authenticated using ((user_id = auth.uid()));

create policy "Users can create own snoozed mail" on public.sh_email_snoozed_mail for INSERT to authenticated with check (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can delete own snoozed mail" on public.sh_email_snoozed_mail for DELETE to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can update own snoozed mail" on public.sh_email_snoozed_mail for UPDATE to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active)) with check (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can view own snoozed mail" on public.sh_email_snoozed_mail for SELECT to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can create own mail rules" on public.sh_email_mail_rules for INSERT to authenticated with check (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can delete own mail rules" on public.sh_email_mail_rules for DELETE to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can update own mail rules" on public.sh_email_mail_rules for UPDATE to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active)) with check (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Users can view own mail rules" on public.sh_email_mail_rules for SELECT to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "dfl_signature_delete" on public.sh_email_user_signatures for DELETE to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "dfl_signature_insert" on public.sh_email_user_signatures for INSERT to authenticated with check (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "dfl_signature_select" on public.sh_email_user_signatures for SELECT to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "dfl_signature_update" on public.sh_email_user_signatures for UPDATE to authenticated using (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active)) with check (((( SELECT auth.uid() AS uid) = user_id)) and exists (select 1 from public.sh_email_mail_access a where a.user_id = (select auth.uid()) and a.active));

create policy "Admins can read active mailboxes" on public.sh_email_mailboxes for SELECT to authenticated using ((EXISTS ( SELECT 1
   FROM sh_email_mail_access a
  WHERE ((a.user_id = auth.uid()) AND (a.active = true) AND (lower(a.role) = 'admin'::text)))));

create policy "draft_versions_insert_own" on public.sh_email_email_draft_versions for INSERT to authenticated with check (((( SELECT auth.uid() AS uid) = user_id) AND (EXISTS ( SELECT 1
   FROM sh_email_mail_access a
  WHERE ((a.user_id = ( SELECT auth.uid() AS uid)) AND a.active)))));

create policy "draft_versions_read_own" on public.sh_email_email_draft_versions for SELECT to authenticated using (((( SELECT auth.uid() AS uid) = user_id) AND (EXISTS ( SELECT 1
   FROM sh_email_mail_access a
  WHERE ((a.user_id = ( SELECT auth.uid() AS uid)) AND a.active)))));

create policy "draft_chunks_insert_own" on public.sh_email_email_draft_attachment_chunks for INSERT to authenticated with check (((( SELECT auth.uid() AS uid) = user_id) AND (EXISTS ( SELECT 1
   FROM sh_email_mail_access a
  WHERE ((a.user_id = ( SELECT auth.uid() AS uid)) AND a.active)))));

create policy "draft_chunks_read_own" on public.sh_email_email_draft_attachment_chunks for SELECT to authenticated using (((( SELECT auth.uid() AS uid) = user_id) AND (EXISTS ( SELECT 1
   FROM sh_email_mail_access a
  WHERE ((a.user_id = ( SELECT auth.uid() AS uid)) AND a.active)))));

create view public.sh_email_email_drafts with (security_invoker=true) as  SELECT DISTINCT ON (user_id, draft_id) version_id,
    draft_id,
    user_id,
    mailbox_email,
    status,
    saved_at,
    payload,
    received_at
   FROM public.sh_email_email_draft_versions
  ORDER BY user_id, draft_id, saved_at DESC, received_at DESC, version_id DESC;

grant select on public.sh_email_email_drafts to authenticated,service_role;

commit;
