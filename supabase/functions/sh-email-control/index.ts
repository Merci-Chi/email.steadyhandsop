import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4'
const text=(value:unknown,max=100000)=>String(value??'').trim().slice(0,max)
const address=(v:unknown)=>text(v,320).toLowerCase()
const validAddress=(v:string)=>/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(v)
const validList=(v:string)=>!v||v.split(/[,;]/).every(x=>validAddress(x.trim()))
const date=(v:unknown)=>{const d=new Date(String(v));if(!Number.isFinite(d.getTime()))throw Error('Invalid date/time');return d.toISOString()}
const assert=(v:unknown,m:string)=>{if(!v)throw Error(m)}
const result=(r:any)=>{if(r.error){console.error('Email control database error',r.error.code);throw Error('Database operation failed.')}return r.data}
const uuid=(v:unknown)=>/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(String(v))
const protectedKey=(req:Request,name:string)=>{const secret=Deno.env.get(name)||'';const supplied=req.headers.get('x-sh-event-secret')||'';return secret.length>=32&&supplied===secret}
const origins=['https://email.steadyhandsop.com','https://admin.steadyhandsop.com']
const restricted=(category:string)=>/^(authentication|marketing)$/i.test(category)
const unresolved=(...parts:unknown[])=>parts.some(p=>/\{\{|\}\}/.test(String(p||'')))
const emojiValue=(v:unknown)=>text(v,64).toLowerCase()==='none'?'':text(v,64)
const languageOf=(v:unknown)=>v==='es'?'es':'en'
const bounded=(value:unknown,max:number)=>{const s=String(value??'').trim();assert(s.length<=max,'Message or field is too long');return s}
const recipientAddress=(v:unknown)=>{const email=bounded(v,320).toLowerCase();assert(validAddress(email)&&!/[\x00-\x1f\x7f"\\]/.test(email),'Invalid email address');return email}
function checkButton(label:string,url:string,allowTemplate:boolean){
 assert(Boolean(label)===Boolean(url),'Provide both a button label and URL')
 if(!url||allowTemplate&&unresolved(url))return
 let dest:URL
 try{dest=new URL(url)}catch{throw Error('Enter a secure HTTPS button URL')}
 assert(/^https:\/\//i.test(url)&&!dest.username&&!dest.password&&!/[\s"<>\\]/.test(url),'Enter a secure HTTPS button URL')
}
function fieldDefaults(b:any){
 const output:Record<string,string>=Object.create(null)
 if(b&&typeof b==='object'&&!Array.isArray(b)){
  const entries=Object.entries(b)
  assert(entries.length<=100,'Too many customizable fields')
  for(const [k,v] of entries)if(/^[a-zA-Z0-9_]{1,64}$/.test(k)&&!['email','recipient_email','mailbox_email','__proto__','constructor','prototype'].includes(k))output[k]=k==='emoji'?emojiValue(v):bounded(v,2000)
 }
 return output
}
function libraryPreferences(v:any){
 assert(v&&typeof v==='object'&&!Array.isArray(v)&&JSON.stringify(v).length<=60000,'Invalid template preferences')
 const family=(k:string)=>/^(preset|custom):[a-zA-Z0-9_-]{1,100}$/.test(k)
 const list=(a:any,max:number,valid:(x:string)=>boolean)=>Array.isArray(a)?[...new Set<string>(a.filter((x:any)=>typeof x==='string'&&valid(x)))].slice(0,max):[]
 const folders=list(v.folders,100,x=>x.length>0&&x.length<=65)
 const placements:Record<string,string>=Object.create(null),tags:Record<string,string[]>=Object.create(null)
 for(const [k,x] of Object.entries(v.placements||{}).slice(0,600))if(family(k)&&typeof x==='string'&&x.length<=65)placements[k]=x
 for(const [k,x] of Object.entries(v.tags||{}).slice(0,600))if(family(k))tags[k]=list(x,8,t=>t.length>0&&t.length<=32)
 return {favorites:list(v.favorites,600,family),recent:list(v.recent,30,family),folders,placements,tags,order:list(v.order,600,family)}
}
async function readLibraryPreferences(db:any,user_id:string){
 const row=result(await db.from('sh_email_library_preferences').select('preferences,revision').eq('user_id',user_id).maybeSingle())
 return {preferences:row?.preferences||{},revision:Number(row?.revision||0)}
}
function messageFields(b:any,allowTemplate:boolean){
 const subject=bounded(b.subject,500),body=bounded(b.body,100000),button_label=bounded(b.button_label,100),button_url=bounded(b.button_url,2048)
 assert(subject&&body&&!/[\r\n]/.test(subject),'Enter a subject and message')
 const footer=b.footer==null?null:bounded(b.footer,4000)
 assert(allowTemplate||!unresolved(subject,body,button_label,button_url,footer),'Replace unresolved template variables before sending')
 checkButton(button_label,button_url,allowTemplate)
 return {subject,body,button_label,button_url,footer}
}
function pageFields(b:any){
 const limit=Math.min(100,Math.max(1,Math.trunc(Number(b.limit)||100)))
 const offset=Math.max(0,Math.trunc(Number(b.offset)||0))
 // Match literal search terms, never interpolate PostgREST operators.
 const query=text(b.query||b.search,100).replace(/[^\p{L}\p{N} .@+\-]/gu,' ').trim()
 return {limit,offset,query}
}
function queueAttachments(input:unknown){
 if(input==null)return []
 if(!Array.isArray(input)||input.length>20)throw Error('Attach up to 20 files')
 let total=0
 return input.map(a=>{
  const filename=bounded(a.filename,180),mimeType=text(a.mimeType,100)||'application/octet-stream'
  const base64=String(a.base64||'').replace(/\s+/g,'')
  const size=base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0)
  total+=size
  assert(total<=10*1024*1024,'Attachments exceed 10 MB')
  assert(filename&&!/[\r\n"]/g.test(filename)&&/^[\w.+-]+\/[\w.+-]+$/.test(mimeType)&&base64.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(base64),'Invalid attachment')
  return {filename,mimeType,base64,size}
 })
}
async function adminFunction(name:string,token:string,body:unknown){
 const response=await fetch(Deno.env.get('SUPABASE_URL')+'/functions/v1/'+name,{method:'POST',headers:{
   'Content-Type':'application/json','Authorization':'Bearer '+token,apikey:Deno.env.get('SUPABASE_ANON_KEY')!
 },body:JSON.stringify(body)})
 if(!response.ok&&name==='sh-email-manage-users'){
  const error=await response.json().catch(()=>({}))
  throw Error(text(error.error,180)||'Mailbox access request failed. Check the user and mailboxes and try again.')
 }
 if(!response.ok)throw Error(name==='sh-mail'?'IMAP connection failed. Check provisioning and server secrets.':'Recipient directory unavailable. Please refresh and try again.')
 return await response.json()
}
async function subscriberAction(db:any,b:any,userId:string){
 const table='sh_email_subscribers',allowed=['subscribed','unsubscribed','bounced']
 if(b.action==='subscribers'){
  const {query,limit,offset}=pageFields(b)
  let q=db.from(table).select('email,name,status,source,created_at,updated_at,consented_at,unsubscribed_at',{count:'exact'}).order('email')
  if(allowed.includes(b.status))q=q.eq('status',b.status)
  if(query)q=q.or('email.ilike.*'+query+'*,name.ilike.*'+query+'*')
  const r=await q.range(offset,offset+limit-1)
  return {items:result(r),total:r.count}
 }
 if(b.action==='save_subscribers'){
  assert(b.confirm_opt_in===true,'Confirm documented consent for these addresses')
  assert(Array.isArray(b.items)&&b.items.length>0&&b.items.length<=500,'Import up to 500 subscribers at once')
  const entries=new Map<string,any>()
  for(const entry of b.items){
   const email=recipientAddress(entry.email)
   entries.set(email,{email,name:text(entry.name,200),source:text(entry.source||b.source,200)||'Manual consent',recorded_by:userId})
  }
  // An import must never silently restore an opt-out or bypass a bounce.
  const rows=result(await db.from(table).upsert([...entries.values()],{onConflict:'email',ignoreDuplicates:true}).select('email'))
  return {ok:true,added:rows.length,skipped:b.items.length-rows.length}
 }
 const email=recipientAddress(b.email),status=b.status,now=new Date().toISOString()
 assert(allowed.includes(status),'Choose a subscriber status')
 const value:any={status,recorded_by:userId,updated_at:now}
 if(status==='subscribed'){
  assert(b.confirm_opt_in===true,'Confirm renewed consent before resubscribing')
  Object.assign(value,{consented_at:now,unsubscribed_at:null,unsubscribe_token:crypto.randomUUID(),source:text(b.source,200)||'Renewed consent'})
 }else if(status==='unsubscribed')value.unsubscribed_at=now
 result(await db.from(table).update(value).eq('email',email).select('email').single())
 return {ok:true}
}
async function queueBatch(db:any,b:any,user:any,token:string,allowed:(email:string)=>boolean){
 const mailbox_email=recipientAddress(b.mailbox_email),status=b.status||'review',test=b.test===true
 const due_at=b.due_at?date(b.due_at):new Date().toISOString(),batch_id=b.batch_id
 assert(allowed(mailbox_email),'Choose an active mailbox')
 assert(['review','draft','queued'].includes(status),'Choose a delivery mode')
 assert(uuid(batch_id),'Please reopen the composer and retry with a valid batch identifier')
 assert(Array.isArray(b.recipients)&&b.recipients.length>0&&b.recipients.length<=500,'Choose 1–500 people')
 const template=b.template_id?result(await db.from('sh_email_templates').select('*').eq('id',b.template_id).maybeSingle()):null
 if(b.template_id)assert(template&&!template.archived,'Choose an active template')
 assert(!/^authentication$/i.test(template?.category||''),'Authentication messages are sent only through the sign-in service')
 const newsletter=!test&&(b.newsletter===true||/^marketing$/i.test(template?.category||'')||b.recipients.some((r:any)=>/^subscribers?$/.test(r.source)))
 const language=languageOf(b.language||template?.language)
 const attachments=queueAttachments(b.attachments)
 const recipients=new Map<string,any>()
 const linked:any[]=[]
 for(const raw of b.recipients){
  const email=recipientAddress(raw.email),source=text(raw.source,32)||'manual'
  if(recipients.has(email))continue
  if(['auth_user','crm','client','square_customer','square_record'].includes(source)){
   assert(raw.id,'Missing directory identifier')
   linked.push({source,id:raw.id,email})
  }else assert(['manual','subscriber','subscribers'].includes(source)||(test&&source==='test'),'Unknown recipient source')
  recipients.set(email,{...raw,email,source})
 }
 if(test)assert(recipients.size===1&&recipients.has(address(user.email)),'Test messages may only go to your signed-in address')
 // Recheck all profile links under the requesting admin's session, including secondary addresses.
 for(let start=0;start<linked.length;start+=100){
  const group=linked.slice(start,start+100)
  const {items}=await adminFunction('admin-client-directory',token,{action:'resolve-recipients',recipients:group})
  assert(Array.isArray(items),'Unable to verify recipient addresses')
  for(const r of group){
   const match=items.find((entry:any)=>entry.source===r.source&&String(entry.id)===String(r.id)&&
    [entry.email,...(entry.emails||[])].some((e:string)=>address(e)===r.email))
   if(!match)recipients.delete(r.email)
  }
 }
 const policy=result(await db.rpc('sh_email_recipient_policy',{p_emails:[...recipients.keys()]}))
 const eligible=new Set(policy.filter((p:any)=>!p.blocked&&(!newsletter||p.subscribed)).map((p:any)=>p.email))
 const jobs:any[]=[]
 let bytes=0
 const attachmentBytes=JSON.stringify(attachments).length
 for(const r of recipients.values()){
  if(!eligible.has(r.email))continue
  const variables:Record<string,string>=Object.create(null)
  for(const [key,val] of Object.entries({...template?.field_defaults,...b.variables,...r.variables})){
   if(/^[a-zA-Z0-9_]{1,64}$/.test(key))variables[key]=bounded(val,2000)
  }
  for(const k of ['first_name','full_name','name','recipient_name','client_name','customer_name','contact_name'])if(!variables[k]||variables[k].includes('@'))variables[k]=(!variables.full_name?.includes('@')?(k==='first_name'?variables.full_name?.split(/\s+/)[0]:variables.full_name):'')|| (language==='es'?'amigo/a':'there')
  variables.greeting=variables.greeting||(language==='es'?'Hola':'Hi')
  variables.recipient_email=r.email;variables.email=r.email;variables.mailbox_email=mailbox_email
  const fill=(key:string)=>String(r[key]??b[key]??template?.[key]??'').replace(/\{\{\s*(\w+)\s*\}\}/g,(match,k)=>k==='emoji'?emojiValue(variables[k]):variables[k]?.trim()?variables[k]:match)
  const message=messageFields({subject:fill('subject'),body:fill('body'),button_label:fill('button_label'),button_url:fill('button_url'),footer:(r.footer??b.footer??template?.footer)==null?null:fill('footer')},status!=='queued')
  const row={...message,recipient:r.email,owner_id:user.id,mailbox_email,status,due_at,batch_id,newsletter,language,branded:true,
   template_id:template?.id||null,dedupe_key:'batch:'+user.id+':'+batch_id+':'+r.email}
  bytes+=attachmentBytes+new TextEncoder().encode(JSON.stringify(row)).length
  assert(bytes<=25*1024*1024,'This selection exceeds 25 MB including each private copy. Select fewer people or smaller files.')
  jobs.push({...row,attachments})
 }
 const inserted=jobs.length?result(await db.from('sh_email_jobs').upsert(jobs,{onConflict:'dedupe_key',ignoreDuplicates:true}).select('id')):[]
 return {ok:true,queued:inserted.length,skipped:b.recipients.length-inserted.length,batch_id}
}

Deno.serve(async req=>{
 const origin=req.headers.get('origin')||''
 const cors={'Access-Control-Allow-Origin':origins.includes(origin)?origin:origins[0],
  'Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info',
  'Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store','Vary':'Origin'}
 const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:cors})
 if(origin&&!origins.includes(origin))return reply({error:'Origin not allowed'},403)
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors})
 if(req.method!=='POST')return reply({error:'Method not allowed'},405)
 const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
 try{
 const b=await req.json(),action=text(b.action,80)
 if(action==='unsubscribe'){
  // Only an explicit POST with the unique current token can opt out. Never disclose subscriber details.
  if(!uuid(b.token))return reply({error:'Invalid subscription link'},400)
  const now=new Date().toISOString()
  result(await db.from('sh_email_subscribers').update({status:'unsubscribed',unsubscribed_at:now,updated_at:now,recorded_by:null})
   .eq('unsubscribe_token',b.token).eq('status','subscribed'))
  return reply({ok:true})
 }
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
 if(!token)return reply({error:'Not signed in'},401)
 const {data:{user},error}=await db.auth.getUser(token)
 if(error||!user)return reply({error:'Not signed in'},401)
 const access=result(await db.from('sh_email_mail_access').select('role,active').eq('user_id',user.id).maybeSingle())
 if(!access?.active)return reply({error:'No email access'},403)
 const team=access.role==='admin'?result(await db.from('team_permissions').select('active,role').eq('user_id',user.id).maybeSingle()):null
 const isAdmin=team?.active===true&&team.role==='ADMIN'
 if(!isAdmin&&(origin===origins[1]||!['state','queue_message','manage_job'].includes(action)))return reply({error:'Active email and team administrator access required'},403)
 if(['subscribers','save_subscribers','subscriber_status'].includes(action))return reply(await subscriberAction(db,b,user.id))
 const all=result(await db.from('sh_email_mailboxes').select('email,display_name,provider,active,connection_status,checked_at').order('email'))
 const assigned=isAdmin?all:result(await db.from('sh_email_mailbox_permissions').select('mailbox_email').eq('user_id',user.id))
 const boxes=all.filter((m:any)=>m.active&&(isAdmin||assigned.some((a:any)=>a.mailbox_email===m.email)))
 const allowed=(m:string)=>boxes.some((x:any)=>x.email===m)
 const adminOnly=()=>assert(isAdmin,'Administrator access required')
 if(action==='library_preferences'){
  adminOnly()
  return reply(await readLibraryPreferences(db,user.id))
 }
 if(action==='save_library_preferences'){
  adminOnly()
  const preferences=libraryPreferences(b.preferences),expected=Number(b.revision)
  assert(Number.isSafeInteger(expected)&&expected>=0,'Invalid preference revision')
  const values={preferences,revision:expected+1,updated_at:new Date().toISOString()}
  const saved=expected===0?await db.from('sh_email_library_preferences').insert({...values,user_id:user.id}).select('preferences,revision').maybeSingle():await db.from('sh_email_library_preferences').update(values).eq('user_id',user.id).eq('revision',expected).select('preferences,revision').maybeSingle()
  if(saved.error?.code==='23505'||!saved.error&&!saved.data)return reply({conflict:true,...await readLibraryPreferences(db,user.id)})
  const row=result(saved)
  return reply({preferences:row.preferences,revision:Number(row.revision)})
 }
 if(action==='queue_batch')return reply(await queueBatch(db,b,user,token,allowed))
  if(action==='forward_source'){
   // Only the same active team/mail administrators who can inspect these jobs may copy them.
   // Attachment data is deliberately fetched one message at a time, never on the list endpoint.
   adminOnly()
   assert(uuid(b.id),'Choose a valid message')
   const j=result(await db.from('sh_email_jobs').select('id,mailbox_email,recipient,cc,subject,body,html,status,created_at,updated_at,button_label,button_url,footer,newsletter,language,template_id,attachments').eq('id',b.id).in('status',['draft','sent']).maybeSingle())
   assert(j,'Draft or sent message not available')
   if(j.template_id){
    const template=result(await db.from('sh_email_templates').select('category').eq('id',j.template_id).maybeSingle())
    assert(!/^authentication$/i.test(template?.category||''),'Authentication messages cannot be forwarded')
   }
   const {template_id,...source}=j
   return reply({job:{...source,html:j.body?'':j.html,attachments:queueAttachments(j.attachments)}})
  }
 if(action==='mailbox_access'){
  adminOnly()
  const operation=b.operation
  assert(['list','set_permissions','grant_access','create_user'].includes(operation),'Unknown access action')
  const payload:any={action:operation}
  if(operation!=='list'){
   assert(Array.isArray(b.mailboxes),'Choose permitted mailboxes')
   const mailboxes=[...new Set<string>(b.mailboxes.map(recipientAddress))]
   assert((mailboxes.length||operation==='set_permissions')&&mailboxes.every(allowed),'Choose active company mailboxes')
   payload.mailboxes=mailboxes
   if(operation==='set_permissions'||operation==='grant_access'){
    assert(uuid(b.user_id),'Choose a valid user')
    payload.user_id=b.user_id
   }else{
    const email=recipientAddress(b.email)
    assert(email.endsWith('@steadyhandsop.com'),'Use a company address')
    assert(typeof b.password==='string'&&b.password.length>=8,'Temporary password must contain at least 8 characters')
    Object.assign(payload,{email,display_name:bounded(b.display_name,120),password:b.password})
   }
  }
  return reply(await adminFunction('sh-email-manage-users',token,payload))
 }
 if(action==='test_mailbox'){
  const mailbox_email=address(b.mailbox_email||b.email)
  assert(allowed(mailbox_email),'Choose an active mailbox')
  const {data}=await adminFunction('sh-mail',token,{action:'connection_test',mailbox_email})
  assert(data?.status==='imap_verified','Mailbox connection failed')
  return reply({ok:true,status:data.status})
 }
 if(action==='alert_counts'){
  adminOnly()
  const base=()=>db.from('sh_email_jobs').select('id',{count:'exact',head:true}).in('status',['review','failed'])
  const r=await Promise.all([
   base().eq('newsletter',false).is('automation_id',null),
   base().eq('newsletter',false).not('automation_id','is',null),
   base().eq('newsletter',true)
  ])
  for(const x of r)assert(!x.error&&Number.isSafeInteger(x.count),'Email counts unavailable')
  return reply({counts:{'email-center.html':r[0].count,'email-automations.html':r[1].count,'newsletters.html':r[2].count}})
 }
 if(action==='state'){
  const {offset,limit,query}=pageFields(b)
  let jobsQ=db.from('sh_email_jobs').select('id,automation_id,owner_id,mailbox_email,recipient,cc,bcc,subject,body,status,due_at,created_at,updated_at,error,provider_id,auto_reply,button_label,button_url,footer,newsletter,language,branded,batch_id,template_id',{count:'exact'}).order('created_at',{ascending:false}).order('id')
  if(!isAdmin)jobsQ=jobsQ.eq('owner_id',user.id).in('mailbox_email',boxes.map((x:any)=>x.email)).eq('branded',false)
  if(b.status==='attention'){
   jobsQ=jobsQ.in('status',['review','failed']);
   if(b.newsletter!==true){jobsQ=jobsQ.eq('newsletter',false);jobsQ=b.automated===true?jobsQ.not('automation_id','is',null):jobsQ.is('automation_id',null)}
  }else if(b.status==='scheduled'||b.status==='queued'){
   const now=new Date().toISOString()
   jobsQ=jobsQ.eq('status','queued')
   jobsQ=b.status==='scheduled'?jobsQ.gt('due_at',now):jobsQ.lte('due_at',now)
  }else if(['review','draft','sending','sent','failed','uncertain','cancelled'].includes(b.status))jobsQ=jobsQ.eq('status',b.status)
  if(b.from)jobsQ=jobsQ.gte('created_at',date(b.from))
  if(b.to)jobsQ=jobsQ.lte('created_at',date(b.to))
  if(b.newsletter===true)jobsQ=jobsQ.eq('newsletter',true)
  if(b.automated===true)jobsQ=jobsQ.not('automation_id','is',null)
  if(uuid(b.automation_id))jobsQ=jobsQ.eq('automation_id',b.automation_id)
  if(uuid(b.batch_id))jobsQ=jobsQ.eq('batch_id',b.batch_id)
  if(b.mailbox_email)jobsQ=jobsQ.eq('mailbox_email',address(b.mailbox_email))
  if(query)jobsQ=jobsQ.or('recipient.ilike.*'+query+'*,subject.ilike.*'+query+'*')
  const [rows,t,r]=await Promise.all([
   !isAdmin&&!boxes.length?{data:[],count:0}:offset?jobsQ.range(offset,offset+limit-1):jobsQ.limit(limit),
   db.from('sh_email_templates').select('*').order('name'),
   isAdmin?db.from('sh_email_automations').select('*').eq('archived',false).order('name'):{data:[]}
  ])
  const jobs=result(rows),templates=result(t).filter((entry:any)=>isAdmin||(!entry.archived&&!restricted(entry.category)))
  return reply({isAdmin,mailboxes:isAdmin?all:boxes,templates,rules:result(r),jobs,total:rows.count??jobs.length})
 }
 if(action==='save_template'){
  adminOnly()
  const preset_key=bounded(b.preset_key,100)||null
  assert(!preset_key||/^[a-z0-9_-]+$/i.test(preset_key),'Invalid preset name')
  const value={name:bounded(b.name,120),category:bounded(b.category,80)||'General',...messageFields(b,true),
   language:languageOf(b.language),field_defaults:fieldDefaults(b.field_defaults),preset_key,updated_at:new Date().toISOString()}
  assert(value.name,'Enter a template name')
  let row
  if(b.id){
   assert(uuid(b.id),'Invalid template')
   row=result(await db.from('sh_email_templates').update(value).eq('id',b.id).select('id').single())
  }else if(preset_key){
   row=result(await db.from('sh_email_templates').upsert({...value,created_by:user.id},{onConflict:'preset_key,language'}).select('id').single())
  }else row=result(await db.from('sh_email_templates').insert({...value,created_by:user.id}).select('id').single())
  return reply({ok:true,id:row.id})
 }
 if(action==='archive_template'){adminOnly();result(await db.from('sh_email_templates').update({archived:b.archived===true,updated_at:new Date().toISOString()}).eq('id',b.id).select('id').single());return reply({ok:true})}
 if(action==='save_rule'){
  adminOnly()
  const mailbox_email=address(b.mailbox_email),trigger_type=text(b.trigger_type,30),delivery_mode=text(b.delivery_mode,30)
  assert(allowed(mailbox_email),'Choose an active mailbox')
  assert(['incoming','event','followup','scheduled','recurring'].includes(trigger_type)&&['auto','review','draft'].includes(delivery_mode),'Invalid trigger or delivery mode')
  const template=result(await db.from('sh_email_templates').select('id,archived,category').eq('id',b.template_id).maybeSingle());assert(template&&!template.archived&&!restricted(template.category),'Choose an active non-marketing, non-authentication template')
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
  if(b.enabled){assert(!rule.archived&&allowed(rule.mailbox_email),'Mailbox is not active or rule is archived');const template=result(await db.from('sh_email_templates').select('id,category').eq('id',rule.template_id).eq('archived',false).maybeSingle());assert(template&&!restricted(template.category),'Template is archived or restricted')}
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
  assert(j&&(isAdmin||(!j.branded&&allowed(j.mailbox_email)&&j.owner_id===user.id)),'Job not available')
  assert(['queued','review','draft','failed'].includes(j.status),'Delivery has started or this job is closed')
  assert(!b.expected_updated_at||b.expected_updated_at===j.updated_at,'Message changed; refresh and review again')
  const op=text(b.operation,40);let update:any={updated_at:new Date().toISOString()}
  if(op==='cancel')update.status='cancelled'
  else if(op==='approve'||op==='send_now'){
   assert(allowed(j.mailbox_email),'Mailbox is not active')
   assert(!unresolved(j.subject,j.body,j.button_label,j.button_url,j.footer),'Replace unresolved template variables before approving')
   if(j.branded)messageFields(j,false)
   assert(j.status!=='failed','Create a new job after reviewing a confirmed failure')
   update.status='queued'
   update.error=null
   if(op==='send_now')update.due_at=new Date().toISOString()
  }else if(op==='edit'){
   assert(j.status!=='failed','Create a new job to retry')
   if(j.branded){
    Object.assign(update,messageFields({...j,...b},j.status!=='queued'))
    if(b.recipient!=null&&!j.auto_reply){
     const address=recipientAddress(b.recipient)
     assert(!j.newsletter||j.recipient===address,'Create a new newsletter to change subscribers')
     update.recipient=address
    }
    update.error=null
   }else{
    update.subject=text(b.subject,500);update.body=text(b.body)
    if(!j.auto_reply){const r=text(b.recipient,2000);assert(validList(r)&&r,'Invalid recipient');update.recipient=r}
   }
   update.html=''
   update.due_at=date(b.due_at??j.due_at)
  } else throw Error('Unknown operation')
  result(await db.from('sh_email_jobs').update(update).eq('id',j.id).eq('status',j.status).eq('updated_at',j.updated_at).select('id').single())
  return reply({ok:true})
 }
 return reply({error:'Unknown action'},400)
 }catch(e){return reply({error:e instanceof Error?e.message:'Request failed'},400)}
})
