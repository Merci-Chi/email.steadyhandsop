import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4'
const origin='https://email.steadyhandsop.com'
const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS'}
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:cors})
const text=(value:unknown,max=100000)=>String(value??'').trim().slice(0,max)
const address=(v:unknown)=>text(v,320).toLowerCase()
const validAddress=(v:string)=>/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(v)
const validList=(v:string)=>!v||v.split(/[,;]/).every(x=>validAddress(x.trim()))
const date=(v:unknown)=>{const d=new Date(String(v));if(!Number.isFinite(d.getTime()))throw Error('Invalid date/time');return d.toISOString()}
const assert=(v:unknown,m:string)=>{if(!v)throw Error(m)}
const result=(r:any)=>{if(r.error){console.error('Email control database error',r.error.code);throw Error('Database operation failed.')}return r.data}
const uuid=(v:unknown)=>/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(String(v))
const protectedKey=(req:Request,name:string)=>{const secret=Deno.env.get(name)||'';const supplied=req.headers.get('x-sh-event-secret')||'';return secret.length>=32&&supplied===secret}
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors})
 if(req.method!=='POST')return reply({error:'Method not allowed'},405)
 const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
 try{
 const b=await req.json(),action=text(b.action,80)
 if(action==='event'){
  if(!protectedKey(req,'SH_EMAIL_EVENT_SECRET'))return reply({error:'Unauthorized'},401)
  const mailbox=address(b.mailbox_email),recipient=address(b.recipient),source=text(b.source,100),external_id=text(b.external_id,180),event_type=text(b.event_type,100)
  assert(source&&external_id&&event_type&&validAddress(recipient),'An event ID, type, source and valid recipient are required')
  assert(result(await db.from('sh_email_mailboxes').select('email').eq('email',mailbox).eq('active',true).maybeSingle()),'Unknown mailbox')
  const variables=b.variables&&typeof b.variables==='object'&&!Array.isArray(b.variables)?Object.fromEntries(Object.entries(b.variables).slice(0,50).map(([k,v])=>[k.slice(0,64),text(v,2000)])):{}
  result(await db.from('sh_email_events').upsert({source,external_id,event_type,recipient,mailbox_email:mailbox,variables},{onConflict:'source,external_id',ignoreDuplicates:true}))
  return reply({ok:true})
 }
 const token=(req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'')
 const {data:{user},error}=await db.auth.getUser(token)
 if(error||!user)return reply({error:'Not signed in'},401)
 const access=result(await db.from('sh_email_mail_access').select('role,active').eq('user_id',user.id).maybeSingle())
 if(!access?.active)return reply({error:'No email access'},403)
 const isAdmin=access.role==='admin'
 const all=result(await db.from('sh_email_mailboxes').select('email,display_name,provider,active,connection_status,checked_at').order('email'))
 const assigned=isAdmin?all:result(await db.from('sh_email_mailbox_permissions').select('mailbox_email').eq('user_id',user.id))
 const boxes=all.filter((m:any)=>m.active&&(isAdmin||assigned.some((a:any)=>a.mailbox_email===m.email)))
 const allowed=(m:string)=>boxes.some((x:any)=>x.email===m)
 const adminOnly=()=>assert(isAdmin,'Administrator access required')
 if(action==='state'){
  const jobsQ=db.from('sh_email_jobs').select('id,automation_id,owner_id,mailbox_email,recipient,cc,bcc,subject,body,status,due_at,created_at,updated_at,error,provider_id,auto_reply').order('created_at',{ascending:false}).limit(200)
  const jobs=isAdmin?result(await jobsQ):boxes.length?result(await jobsQ.eq('owner_id',user.id).in('mailbox_email',boxes.map((x:any)=>x.email))):[]
  const templates=result(await db.from('sh_email_templates').select('*').order('name')).filter((t:any)=>isAdmin||!t.archived)
  const rules=isAdmin?result(await db.from('sh_email_automations').select('*').eq('archived',false).order('name')):[]
  return reply({isAdmin,mailboxes: isAdmin?all:boxes,templates,rules,jobs})
 }
 if(action==='save_template'){
  adminOnly();const value={name:text(b.name,120),category:text(b.category,80)||'General',subject:text(b.subject,500),body:text(b.body),updated_at:new Date().toISOString()}
  assert(value.name&&value.subject&&value.body,'Name, subject and message are required')
  if(b.id){assert(uuid(b.id),'Invalid template');result(await db.from('sh_email_templates').update(value).eq('id',b.id).select('id').single())}
  else result(await db.from('sh_email_templates').insert({...value,created_by:user.id}))
  return reply({ok:true})
 }
 if(action==='archive_template'){adminOnly();result(await db.from('sh_email_templates').update({archived:b.archived===true,updated_at:new Date().toISOString()}).eq('id',b.id).select('id').single());return reply({ok:true})}
 if(action==='save_rule'){
  adminOnly()
  const mailbox_email=address(b.mailbox_email),trigger_type=text(b.trigger_type,30),delivery_mode=text(b.delivery_mode,30)
  assert(allowed(mailbox_email),'Choose an active mailbox')
  assert(['incoming','event','followup','scheduled','recurring'].includes(trigger_type)&&['auto','review','draft'].includes(delivery_mode),'Invalid trigger or delivery mode')
  const template=result(await db.from('sh_email_templates').select('id,archived').eq('id',b.template_id).maybeSingle());assert(template&&!template.archived,'Choose an active template')
  const timezone=text(b.timezone,80)||'America/Los_Angeles';new Intl.DateTimeFormat('en-US',{timeZone:timezone}).format()
  const integer=(v:unknown,min:number,max:number)=>{const n=Number(v);assert(Number.isInteger(n)&&n>=min&&n<=max,'Invalid number');return n}
  const recipient=address(b.recipient),event_type=text(b.event_type,100)
  if(['scheduled','recurring'].includes(trigger_type))assert(validAddress(recipient)&&b.next_run_at,'A recipient and schedule are required')
  if(['event','followup'].includes(trigger_type))assert(event_type,'Enter an event type')
  const v:any={name:text(b.name,120),mailbox_email,template_id:b.template_id,trigger_type,event_type,recipient,
   sender_match:text(b.sender_match,320),subject_match:text(b.subject_match,300),delay_minutes:integer(b.delay_minutes??0,0,525600),
   delivery_mode,cooldown_hours:integer(b.cooldown_hours??24,1,8760),outside_hours:b.outside_hours===true,business_start:integer(b.business_start??9,0,23),business_end:integer(b.business_end??17,1,24),timezone,
   starts_at:b.starts_at?date(b.starts_at):null,ends_at:b.ends_at?date(b.ends_at):null,next_run_at:b.next_run_at?date(b.next_run_at):null,
   recurrence_minutes:integer(b.recurrence_minutes??1440,60,525600),updated_at:new Date().toISOString()}
  assert(v.name&&v.business_end>v.business_start&&(!v.starts_at||!v.ends_at||v.starts_at<v.ends_at),'Invalid automation details')
  // Save disabled; deliberate separate enabling action required.
  v.enabled=false
  if(b.id)result(await db.from('sh_email_automations').update(v).eq('id',b.id).eq('archived',false).select('id').single())
  else result(await db.from('sh_email_automations').insert({...v,created_by:user.id}))
  return reply({ok:true})
 }
 if(action==='toggle_rule'){
  adminOnly()
  const rule=result(await db.from('sh_email_automations').select('*').eq('id',b.id).single())
  if(b.enabled){assert(!rule.archived&&allowed(rule.mailbox_email),'Mailbox is not active or rule is archived');assert(result(await db.from('sh_email_templates').select('id').eq('id',rule.template_id).eq('archived',false).maybeSingle()),'Template is archived')}
  result(await db.from('sh_email_automations').update({enabled:b.enabled===true,enabled_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq('id',b.id).select('id').single())
  return reply({ok:true})
 }
 if(action==='delete_rule'){
  adminOnly()
  // Retire instead of erasing audit history. Existing jobs still reference the disabled rule.
  result(await db.from('sh_email_automations').update({enabled:false,archived:true,updated_at:new Date().toISOString()}).eq('id',b.id).select('id').single())
  result(await db.from('sh_email_jobs').update({status:'cancelled',error:'Automation retired',updated_at:new Date().toISOString()}).eq('automation_id',b.id).in('status',['queued','review','draft']))
  return reply({ok:true})
 }
 if(action==='save_mailbox'){
  adminOnly();const email=address(b.email);assert(validAddress(email)&&email.endsWith('@steadyhandsop.com'),'Use a Steady Hands mailbox')
  const provider=text(b.provider,40);assert(['hostinger','google','other'].includes(provider),'Unsupported connection type')
  result(await db.from('sh_email_mailboxes').upsert({email,display_name:text(b.display_name,100),provider,active:b.active!==false,connection_status:'unverified'},{onConflict:'email'}))
  return reply({ok:true})
 }
 if(action==='queue_message'){
  const mailbox_email=address(b.mailbox_email),recipient=text(b.recipient,2000),cc=text(b.cc,2000),bcc=text(b.bcc,2000)
  assert(allowed(mailbox_email)&&recipient&&validList(recipient)&&validList(cc)&&validList(bcc),'Choose an authorized mailbox and valid recipient(s)')
  const due_at=b.due_at?date(b.due_at):new Date().toISOString()
  const status=b.status==='review'?'review':b.status==='draft'?'draft':'queued'
  const attachments=Array.isArray(b.attachments)?b.attachments:[]
  assert(JSON.stringify(attachments).length<16000000,'Attachments exceed the queue limit')
  const row={owner_id:user.id,mailbox_email,recipient,cc,bcc,subject:text(b.subject,500),body:text(b.body),html:text(b.html),attachments,status,due_at}
  const job=result(await db.from('sh_email_jobs').insert(row).select('id').single())
  return reply({ok:true,id:job.id})
 }
 if(action==='manage_job'){
  const j=result(await db.from('sh_email_jobs').select('*').eq('id',b.id).maybeSingle())
  assert(j&&(isAdmin||(allowed(j.mailbox_email)&&j.owner_id===user.id)),'Job not available')
  assert(['queued','review','draft','failed'].includes(j.status),'Delivery has started or this job is closed')
  assert(!b.expected_updated_at||b.expected_updated_at===j.updated_at,'Message changed; refresh and review again')
  const op=text(b.operation,40);let update:any={updated_at:new Date().toISOString()}
  if(op==='cancel')update.status='cancelled'
  else if(op==='approve'||op==='send_now'){assert(allowed(j.mailbox_email),'Mailbox is not active');assert(!/\{\{\s*\w+\s*\}\}/.test(j.subject+' '+j.body),'Replace unresolved template variables before approving');assert(j.status!=='failed','Create a new job after reviewing a confirmed failure');update.status='queued';if(op==='send_now')update.due_at=new Date().toISOString()}
  else if(op==='edit'){
   assert(j.status!=='failed','Create a new job to retry')
   update.subject=text(b.subject,500);update.body=text(b.body);update.html='';update.due_at=date(b.due_at)
   if(!j.auto_reply){const r=text(b.recipient,2000);assert(validList(r)&&r,'Invalid recipient');update.recipient=r}
  } else throw Error('Unknown operation')
  result(await db.from('sh_email_jobs').update(update).eq('id',j.id).eq('status',j.status).eq('updated_at',j.updated_at).select('id').single())
  return reply({ok:true})
 }
 return reply({error:'Unknown action'},400)
 }catch(e){return reply({error:e instanceof Error?e.message:'Request failed'},400)}
})
