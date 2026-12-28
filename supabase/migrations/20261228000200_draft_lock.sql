create or replace function public.sh_email_claim_imap_draft_sync(p_user uuid,p_draft uuid,p_mailbox text,p_token uuid)
returns boolean language sql security invoker set search_path='' as $$
 with claimed as (
 insert into public.sh_email_imap_draft_sync(user_id,draft_id,mailbox_email,lock_token,lock_until)
 values(p_user,p_draft,p_mailbox,p_token,now()+interval '3 minutes')
 on conflict(user_id,draft_id,mailbox_email) do update set lock_token=p_token,lock_until=now()+interval '3 minutes'
 where public.sh_email_imap_draft_sync.lock_until is null or public.sh_email_imap_draft_sync.lock_until<now()
 returning 1
 ) select exists(select 1 from claimed);
$$;
revoke all on function public.sh_email_claim_imap_draft_sync(uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.sh_email_claim_imap_draft_sync(uuid,uuid,text,uuid) to service_role;
