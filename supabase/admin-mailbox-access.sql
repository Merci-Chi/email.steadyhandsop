-- Requires the directory review migration. No roles or user assignments are changed on installation.
begin;

-- Restrict the directory returned to active mail users and existing, verified internal team members.
-- Pagination is applied by the Edge Function, so Auth's first-page limit cannot hide assignments.
create or replace function public.sh_email_access_directory(p_actor uuid,p_target uuid default null)
returns table(user_id uuid,email text,display_name text,role text,active boolean,eligible boolean,team_role text,mailboxes text[])
language sql stable security definer set search_path='' as $$
 with candidates as (
   select u.id,lower(trim(u.email)) as addr,
     coalesce(nullif(c.display_name,''),nullif(u.raw_user_meta_data->>'display_name',''),split_part(u.email,'@',1)) as display_name,
     coalesce(a.role,'user') as mail_role,coalesce(a.active,false) as has_access,t.role::text as team_role,
     coalesce(t.active is true and c.disabled_at is null and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until<=now())
      and lower(trim(u.email)) ~ '^[^@[:space:]]+@steadyhandsop\.com$'
      and coalesce(a.role,'user')='user'
      and not exists (select 1 from public.admin_directory_reviews r
        where (r.user_id=u.id or r.email=lower(trim(u.email))) and r.disposition in ('spam','deleted','disabled')),false) as eligible
   from auth.users u
   left join public.team_permissions t on t.user_id=u.id
   left join public.callcenter_profiles c on c.user_id=u.id
   left join public.sh_email_mail_access a on a.user_id=u.id
   where (p_target is null or u.id=p_target) and u.deleted_at is null and (t.active is true or a.active is true)
    and exists (
      select 1 from public.team_permissions actor
      join public.sh_email_mail_access access on access.user_id=actor.user_id
      where actor.user_id=p_actor and actor.active and actor.role='ADMIN' and access.active and access.role='admin'
    )
 )
 select c.id,c.addr::text,c.display_name::text,c.mail_role::text,c.has_access,c.eligible,c.team_role,
  array(select box.email::text from public.sh_email_mailboxes box where box.active and c.has_access and
    (c.mail_role='admin' or exists(select 1 from public.sh_email_mailbox_permissions perm
      where perm.user_id=c.id and perm.mailbox_email=box.email)) order by box.email)
 from candidates c where c.has_access or c.eligible
$$;
revoke all on function public.sh_email_access_directory(uuid,uuid) from public,anon,authenticated;
grant execute on function public.sh_email_access_directory(uuid,uuid) to service_role;

-- Replace memberships and record the change together, after rechecking the operator and target.
create or replace function public.sh_email_set_access(p_actor uuid,p_target uuid,p_action text,p_mailboxes text[])
returns void language plpgsql security definer set search_path='' as $$
declare
 target_email text;
 old_access public.sh_email_mail_access%rowtype;
 adding boolean;
begin
 if p_actor is null or p_target is null or p_target=p_actor or not exists (
  select 1 from public.team_permissions t join public.sh_email_mail_access a on a.user_id=t.user_id
  where t.user_id=p_actor and t.active and t.role='ADMIN' and a.active and a.role='admin'
 ) then raise exception 'Active administrator access required'; end if;
 if p_action is null or p_action not in ('create_user','grant_access','set_permissions')
    or p_mailboxes is null or (cardinality(p_mailboxes)=0 and p_action<>'set_permissions')
    or exists(select 1 from unnest(p_mailboxes) x where not exists
      (select 1 from public.sh_email_mailboxes b where b.active and b.email=x))
 then raise exception 'Invalid mailbox assignment'; end if;

 select lower(trim(u.email)) into target_email from auth.users u
 where u.id=p_target and u.deleted_at is null for update;
 if not found then raise exception 'Account unavailable'; end if;
 select * into old_access from public.sh_email_mail_access where user_id=p_target for update;
 if coalesce(old_access.role,'user')<>'user' then raise exception 'Administrator accounts are protected'; end if;
 if p_action='set_permissions' and old_access.active is not true then raise exception 'User is inactive'; end if;
 if p_action<>'set_permissions' and old_access.active is true then raise exception 'Account already has access'; end if;
 adding:=exists(select 1 from unnest(p_mailboxes) x where not exists(
  select 1 from public.sh_email_mailbox_permissions p where p.user_id=p_target and p.mailbox_email=x));

 if p_action='create_user' then
  -- Reserved for a new login created by the authenticated Edge Function in the same request.
  if old_access.id is not null or not exists (
   select 1 from auth.users u where u.id=p_target and u.email_confirmed_at is not null
    and lower(u.email) ~ '^[^@[:space:]]+@steadyhandsop\.com$'
    and u.created_at>now()-interval '5 minutes' and u.raw_user_meta_data->>'sh_email_force_setup'='true'
  ) then raise exception 'New company login required'; end if;
 elsif p_action='grant_access' or adding then
  if not exists(select 1 from public.sh_email_access_directory(p_actor,p_target) d where d.eligible)
  then raise exception 'Verified active team account required'; end if;
 end if;

 insert into public.sh_email_mail_access(user_id,mailbox_email,role,active)
 values(p_target,coalesce(target_email,old_access.mailbox_email),'user',cardinality(p_mailboxes)>0)
 on conflict(user_id) do update set active=excluded.active,mailbox_email=excluded.mailbox_email
 where public.sh_email_mail_access.role='user';
 if not found then raise exception 'Administrator accounts are protected'; end if;
 delete from public.sh_email_mailbox_permissions where user_id=p_target and not (mailbox_email=any(p_mailboxes));
 insert into public.sh_email_mailbox_permissions(user_id,mailbox_email)
 select distinct p_target,x from unnest(p_mailboxes) x on conflict(user_id,mailbox_email) do nothing;
 insert into public.admin_directory_audit(actor_id,action,subject_ids)
 values(p_actor,case when cardinality(p_mailboxes)=0 then 'revoke_mail_access' else 'mail_'||p_action end,array[p_target]);
end $$;
revoke all on function public.sh_email_set_access(uuid,uuid,text,text[]) from public,anon,authenticated;
grant execute on function public.sh_email_set_access(uuid,uuid,text,text[]) to service_role;
notify pgrst,'reload schema';
commit;
