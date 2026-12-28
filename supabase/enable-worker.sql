-- Optional production setup. Run only after staging and setting the same
-- high-entropy SH_EMAIL_WORKER_SECRET in Edge Function Secrets and Vault
-- secret sh_email_worker_secret. Never paste the secret into this file.
do $$
begin
 if not exists(select 1 from vault.secrets where name='sh_email_worker_secret') then
  raise exception 'Set the dedicated sh_email_worker_secret Vault entry first';
 end if;
 if exists(select 1 from cron.job where active and jobname <> 'sh-email-worker' and command like '%/sh-mail%') then
  raise exception 'Review existing Steady Hands email Cron jobs before enabling';
 end if;
end $$;
select cron.schedule('sh-email-worker','* * * * *',$job$
with stamp as materialized (select floor(extract(epoch from clock_timestamp()))::bigint::text as ts),
key as materialized (select decrypted_secret as secret from vault.decrypted_secrets where name='sh_email_worker_secret')
select net.http_post(
 url:='https://glonbvrcudwuzjundrii.supabase.co/functions/v1/sh-mail',
 headers:=jsonb_build_object('Content-Type','application/json','x-sh-cron-timestamp',stamp.ts,'x-sh-cron-signature',encode(extensions.hmac('sh-email-worker:'||stamp.ts,key.secret,'sha256'),'hex')),
 body:='{}'::jsonb,timeout_milliseconds:=100000
) from stamp cross join key
where length(key.secret)>=32;
$job$);
