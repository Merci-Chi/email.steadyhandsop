// node --test test-business-events.mjs checks safety invariants offline.
// node test-business-events.mjs --fixture prints a read-only PostgreSQL smoke test
// of the actual adapter SELECTs over synthetic, isolated VALUES. Expect both flags true.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
const sql=readFileSync(new URL('./supabase/optional-business-events.sql',import.meta.url),'utf8')
const extract=key=>sql.split('-- BEGIN fixture '+key+'\n')[1].split('-- END fixture '+key)[0]
  .replaceAll('public.','').replaceAll('auth.users','fake_users').replaceAll('now()','timestamptz \'2026-12-29 17:02+00\'')
const fixture=[
"with fake_users(id,email,email_confirmed_at,deleted_at,banned_until) as (values (1,'alex@example.org',now(),null::timestamptz,null::timestamptz),(2,'unverified@example.org',null,null,null),(3,'blocked@example.org',now(),null,null),(4,'bounced@example.org',now(),null,null))",
"portal_profiles(user_id,full_name) as (values (1,'Alex Example'),(2,'Unverified'),(3,'Blocked'),(4,'Bounced'))",
"admin_directory_reviews(user_id,email,disposition) as (values(3,'blocked@example.org','disabled'))",
"sh_email_subscribers(email,status) as (values ('bounced@example.org','bounced'))",
"portal_service_requests(id,status,created_at,deleted_at,user_id,preferred_contact_method,preferred_contact_value) as (select id,st,timestamptz '2026-12-29 17:00+00',null::timestamptz,uid,method,contact from (values (1,'submitted',1,'email','Alex@example.org'),(2,'submitted',1,'email','wrong@example.org'),(3,'submitted',1,'text','10000000'),(4,'declined',1,null,null),(5,'submitted',2,null,null),(6,'submitted',3,null,null),(7,'submitted',4,null,null)) q(id,st,uid,method,contact))",
"portal_website_projects(id,status,updated_at,user_id) as (values(8,'live',timestamptz '2026-12-29 17:00+00',1),(9,'in_development',timestamptz '2026-12-29 17:00+00',1))",
"sh_consultation_bookings(id,updated_at,start_at,confirmation_email_sent_at,customer_email,status) as (select id,timestamptz '2026-12-28 17:00+00',timestamptz '2026-12-30 17:00+00',sent,addr,st from (values (10,null::timestamptz,'alex@example.org','confirmed'),(11,null,'alex@example.org','cancelled'),(12,null,'unknown@example.org','confirmed'),(13,now(),'alex@example.org','confirmed')) t(id,sent,addr,st))",
'candidates as ('+extract('sources')+')',
"sources as (select * from candidates where occurred_at>=greatest(timestamptz '2026-12-29 00:00+00',timestamptz '2026-12-29 17:02+00'-interval '15 minutes') and occurred_at<=timestamptz '2026-12-29 17:02+00')",
"first_seen(kind,source_id) as (select kind,source_id from sources where source_id<>13)",
"sh_email_automations(event_type,trigger_type,enabled,archived,enabled_at,starts_at,ends_at,template_id,created_by,mailbox_email) as (select event,'event',active,false,activated,null::timestamptz,null::timestamptz,t,1,'sender@steadyhandsop.com' from (values ('request_received',true,timestamptz '2026-12-29 06:00+00',1),('request_received',true,timestamptz '2026-12-29 06:00+00',2),('project_completed',false,timestamptz '2026-12-29 06:00+00',1),('project_completed',true,timestamptz '2026-12-29 17:01+00',1),('project_completed',true,timestamptz '2026-12-29 06:00+00',3),('appointment_tomorrow',true,timestamptz '2026-12-29 06:00+00',2)) a(event,active,activated,t))",
"sh_email_templates(id,category,archived) as (values(1,'Welcome letters',false),(2,'Support',false),(3,'Marketing',false))",
"sh_email_mailboxes(email,active) as (values ('sender@steadyhandsop.com',true))",
"sh_email_mail_access(user_id,role,active) as (values (1,'admin',true))",
"team_permissions(user_id,role,active) as (values (1,'ADMIN',true))",
'events(source,external_id,event_type,recipient,mailbox_email,variables,created_at) as ('+extract('rules')+')'
].join(',\n')+'\n'+[
 "select (select array_agg(kind||source_id::text order by 1) from candidates) is not null",
 " and (select count(*) from candidates)=5 and (select count(*) from candidates where source_id in (1,8,10,13))=5",
 " and (select count(*) from candidates where kind='booking_confirmed' and source_id=10)=1",
 " and (select count(*) from candidates where kind='appointment_tomorrow' and variables->>'appointment_date'='2026-12-30 09:00 Pacific')=2",
 " as source_checks, (select array_agg(event_type order by event_type) from events)=array['appointment_tomorrow','request_received']",
 " and (select bool_and(variables->>'first_name'='Alex' and recipient='alex@example.org') from events) as rule_checks;"
].join('\n')
if(process.argv.includes('--fixture')){
 console.log(fixture)
}else{
 test('the optional collector can never activate mail rules or write to business tables',()=>{
  const writes=[...sql.matchAll(/\b(?:insert into|update|delete from)\s+public\.(\w+)/gi)].map(m=>m[1])
  assert.deepEqual([...new Set(writes)].sort(),['sh_email_business_seen','sh_email_events','sh_email_jobs'])
  assert.doesNotMatch(sql,/create\s+trigger|update\s+public\.sh_email_automations|http_post/i)
  assert.match(sql,/if not exists \(select 1 from cron.job/)
  assert.match(sql,/pg_try_advisory_xact_lock/)
  for(const fn of ['business_sources','collect_business_events']){
   assert.ok(sql.includes('revoke all on function public.sh_email_'+fn+'() from public,anon,authenticated'))
   assert.ok(sql.includes('grant execute on function public.sh_email_'+fn+'() to service_role'))
  }
 })
 test('no history replay, repeated emissions, stale queued jobs, or marketing sources',()=>{
  for(const guard of ['greatest(installed_at','on conflict(source,external_id) do nothing','a.enabled_at<=s.occurred_at','a.enabled and not a.archived',"a.trigger_type='event'","'authentication','marketing'","s.recipient=e.recipient","status='cancelled'","j.status in ('queued','review','draft')","where status='live'","where status='confirmed'","on conflict do nothing returning kind,source_id"])assert.ok(sql.includes(guard),guard)
  assert.doesNotMatch(extract('sources'),/crm|square|newsletter|manual_payments|customer_no_reply|invoice_due|project_starts|project_ends/i)
 })
 test('synthetic SQL uses no actual tables or side effects',()=>{
  assert.doesNotMatch(fixture,/\b(?:auth\.|public\.|insert|update|delete|drop|alter|create)\b/i)
  assert.match(fixture,/u.email_confirmed_at is not null/)
  assert.match(fixture,/c.matches=1/)
 })
}
