import {stripTypeScriptTypes} from 'node:module'
import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'

const control=fs.readFileSync('supabase/functions/sh-email-control/index.ts','utf8').replace(/^import.*\n/,'')
const mail=fs.readFileSync('supabase/functions/sh-mail/index.ts','utf8')
const worker=mail.slice(mail.indexOf('function dbValue'),mail.indexOf('async function runMailWorker'))
const adminOrigin='https://admin.steadyhandsop.com',emailOrigin='https://email.steadyhandsop.com'
const mailbox='mailbox@steadyhandsop.com',owner='admin@example.org',optedIn='person@example.org',token=crypto.randomUUID()
const tables={
 sh_email_mail_access:['staff','admin','former'].map(user_id=>({user_id,role:user_id==='staff'?'user':'admin',active:true})),
 team_permissions:[{user_id:'admin',role:'ADMIN',active:true},{user_id:'former',role:'ADMIN',active:false}],
 sh_email_mailboxes:[{email:mailbox,active:true}],
 sh_email_mailbox_permissions:[{mailbox_email:mailbox,user_id:'staff'}],
 sh_email_subscribers:[{email:optedIn,status:'subscribed',unsubscribe_token:token},{email:'bounce@example.org',status:'bounced'}],
 sh_email_library_preferences:[],sh_email_jobs:[],sh_email_templates:[],sh_email_automations:[],sh_email_delivery_logs:[],sh_email_automation_runs:[]
}
const auth={getUser:async id=>({data:{user:id?{id,email:owner}:null},error:null})}
const db={auth,from(table){
 const rows=tables[table]
 if(!rows)throw Error('Unknown test table '+table)
 let mode='select',value,one=false,conflicts,ignore,offset=0,end=Infinity,fields='*'
 const conditions=[]
 const filters={eq:(a,b)=>a===b,is:(a,b)=>b===null?a==null:a===b,in:(a,b)=>b.includes(a),gt:(a,b)=>a>b,lte:(a,b)=>a<=b,gte:(a,b)=>a>=b,lt:(a,b)=>a<b}
 const q={
  select:v=>{fields=v;return q},single:()=>{one=true;return q},maybeSingle:()=>{one=true;return q},
  order:()=>q,limit:n=>{end=n;return q},range:(a,b)=>{offset=a;end=b+1;return q},
  insert(v){mode='insert';value=v;return q},
  upsert(v,o){mode='upsert';value=v;conflicts=o.onConflict.split(',');ignore=o.ignoreDuplicates;return q},
  update(v){mode='update';value=v;return q},
  then(resolve,reject){
   try{
    let items=rows.filter(row=>conditions.every(c=>c(row)))
    if(mode==='insert'||mode==='upsert'){
     items=[]
     for(const v of Array.isArray(value)?value:[value]){
      if(table==='sh_email_library_preferences'&&mode==='insert'&&rows.some(row=>row.user_id===v.user_id)){resolve({error:{code:'23505'},data:null});return}
      const found=conflicts&&rows.find(row=>conflicts.every(k=>v[k]===row[k]))
      if(found){if(!ignore)items.push(Object.assign(found,v));continue}
      const row={id:crypto.randomUUID(),updated_at:new Date().toISOString(),archived:false,...v}
      if(table==='sh_email_subscribers')Object.assign(row,{unsubscribe_token:crypto.randomUUID(),status:'subscribed'})
      rows.push(row);items.push(row)
     }
    }
    if(mode==='update')items.forEach(row=>Object.assign(row,value))
    const count=items.length
    items=items.slice(offset,end)
    if(fields!=='*')items=items.map(row=>Object.fromEntries(fields.split(',').map(k=>[k,row[k]])))
    resolve({data:structuredClone(one?items[0]??null:items),count,error:null})
   }catch(err){reject(err)}
  }
 }
 for(const [name,f] of Object.entries(filters))q[name]=(key,b)=>{conditions.push(row=>f(row[key],b));return q}
 q.not=(key,op,value)=>{conditions.push(row=>!filters[op](row[key],value));return q};
 return q
},rpc:async(name,args)=>{
 if(name==='sh_email_claim_job')return {data:[claimed]}
 assert.equal(name,'sh_email_recipient_policy')
 return {data:args.p_emails.map(email=>{
  const s=tables.sh_email_subscribers.find(row=>row.email===email)
  return {email,blocked:s?.status==='bounced'||email==='spam@example.org',subscribed:s?.status==='subscribed',unsubscribe_token:s?.unsubscribe_token}
 })}
}}
let handler,claimed
const sent=[]
const fetch=async(url,req)=>{
 assert.ok(req.headers.Authorization==='Bearer admin')
 const body=JSON.parse(req.body)
 if(url.endsWith('/sh-email-manage-users')){
  if(body.action==='list'){assert.deepEqual(body,{action:'list'});return Response.json({users:[],mailboxes:[mailbox]})}
  assert.deepEqual(Object.keys(body).sort(),['grant_access','set_permissions'].includes(body.action)?['action','mailboxes','user_id']:['action','display_name','email','mailboxes','password'])
  return Response.json({ok:true})
 }
 if(url.endsWith('/sh-mail')){
  assert.deepEqual(body,{action:'connection_test',mailbox_email:mailbox})
  return Response.json({data:{status:'imap_verified'}})
 }
 assert.ok(url.endsWith('/admin-client-directory')&&body.action==='resolve-recipients')
 return Response.json({items:body.recipients.filter(r=>r.id!=='stale'),missing:[]})
}
const globals={Deno:{env:{get:()=>''},serve:f=>{handler=f}},Request,Response,fetch,URL,Date,console,crypto,TextEncoder,createClient:()=>db}
vm.runInNewContext(stripTypeScriptTypes(control,{mode:'transform'}),globals)
const context={...globals,uuidPattern:/^[0-9a-f-]{36}$/i,trackedSend:async(db,user,from,entry)=>{sent.push(entry);return {status:'accepted'}}}
vm.runInNewContext(stripTypeScriptTypes(worker,{mode:'transform'})+';this.exports={processJob,addRuleJob,brandedMessage}',context)
const {processJob,brandedMessage,addRuleJob}=context.exports
const invoke=async(action,data={},id='admin',origin=adminOrigin)=>{
 const headers={Origin:origin,'Content-Type':'application/json'}
 if(id)headers.Authorization='Bearer '+id
 const response=await handler(new Request('https://example.invalid/',{method:'POST',headers,body:JSON.stringify({action,...data})}))
 return {status:response.status,data:await response.json(),origin:response.headers.get('access-control-allow-origin')}
}
const batch=(fields={})=>({batch_id:crypto.randomUUID(),mailbox_email:mailbox,subject:'Greetings',body:'Hello',recipients:[{email:optedIn}],status:'queued',...fields})
test('admin API requires valid origin, active team admin and active mail admin',async()=>{
 assert.equal((await invoke('state',{},'admin','https://foreign.example.org')).status,403)
 assert.equal((await invoke('state',{},null)).status,401)
 assert.equal((await invoke('state')).origin,adminOrigin)
 for(const id of ['staff','former']){
  assert.equal((await invoke('queue_batch',batch(),id)).status,403)
  assert.equal((await invoke('subscribers',{},id,emailOrigin)).status,403)
 }
 assert.equal((await invoke('test_mailbox',{mailbox_email:mailbox})).data.status,'imap_verified')
})
test('private copies recheck stale links, remove duplicates and apply suppressions and resolved personalizations',async()=>{
 const input=batch({subject:'Hi {{first_name}}',body:'This is for {{recipient_email}}',recipients:[
  {email:'person@example.org',id:'profile',source:'client',variables:{first_name:'Lee'}},
  {email:'PERSON@example.org'},{email:'spam@example.org'},{email:'bounce@example.org'},
  {email:'stale@example.org',id:'stale',source:'crm'},{email:'other@example.org',variables:{first_name:'Dev'}}
 ]})
 const {data}=await invoke('queue_batch',input)
 assert.deepEqual([data.queued,data.skipped],[2,4])
 const [a,b]=tables.sh_email_jobs
 assert.equal(a.subject,'Hi Lee')
 assert.equal(a.body,'This is for person@example.org')
 assert.equal(b.subject,'Hi Dev')
 assert.ok(!a.cc&&!a.bcc&&!a.html&&a.branded)
 assert.equal((await invoke('queue_batch',input)).data.queued,0)
 const page=await invoke('state',{status:'queued',offset:1,limit:1})
 assert.equal(page.data.jobs.length,1)
 assert.equal(page.data.total,2)
})
test('draft and review remain unsent until resolved and approved, unsafe links and forged tests fail',async()=>{
 const issue={body:'{{unknown}}'}
 assert.equal((await invoke('queue_batch',batch(issue))).status,400)
 assert.equal((await invoke('queue_batch',batch({...issue,status:'review'}))).status,200)
 const j=tables.sh_email_jobs.at(-1)
 assert.equal((await invoke('manage_job',{id:j.id,operation:'approve'})).status,400)
 assert.equal((await invoke('manage_job',{id:j.id,operation:'edit',body:'Updated'})).status,200)
 assert.equal((await invoke('manage_job',{id:j.id,operation:'approve'})).status,200)
 assert.equal(j.status,'queued')
 for(const fields of [{button_label:'Go',button_url:'javascript:alert(1)'},{test:true},{subject:'title\r\nBcc:evil@example.org'},{attachments:[{filename:'a',base64:'invalid'}]}]){
  assert.equal((await invoke('queue_batch',batch(fields))).status,400)
 }
 assert.equal((await invoke('queue_batch',batch({test:true,newsletter:true,recipients:[{email:owner,source:'test'}]}))).data.queued,1)
})
test('newsletter list hides unsubscribe tokens, imports preserve opt-outs and transactional opt-in is separate',async()=>{
 const input=batch({newsletter:true,recipients:[{email:optedIn},{email:owner}]})
 assert.equal((await invoke('queue_batch',input)).data.queued,1)
 assert.equal((await invoke('state',{newsletter:true})).data.total,1)
 const list=await invoke('subscribers',{status:'subscribed'})
 assert.ok(!('unsubscribe_token' in list.data.items[0]))
 const entries={items:[{email:optedIn}]}
 assert.equal((await invoke('save_subscribers',entries)).status,400)
 const j=tables.sh_email_jobs.at(-1)
 assert.equal((await invoke('unsubscribe',{token},null,emailOrigin)).status,200)
 assert.equal((await invoke('save_subscribers',{...entries,confirm_opt_in:true})).data.skipped,1)
 assert.equal(tables.sh_email_subscribers[0].status,'unsubscribed')
 claimed=j;j.status='sending'
 await processJob(db)
 assert.equal(j.status,'cancelled')
 assert.equal(sent.length,0)
 assert.equal((await invoke('subscriber_status',{email:optedIn,status:'subscribed'})).status,400)
 await invoke('subscriber_status',{email:optedIn,status:'subscribed',confirm_opt_in:true})
 const s=tables.sh_email_subscribers[0]
 assert.notEqual(s.unsubscribe_token,token)
 await invoke('unsubscribe',{token},null,emailOrigin)
 assert.equal(s.status,'subscribed')
})
test('branded delivery escapes contact values, renders CTA and unique opt-out link with plaintext fallback',async()=>{
 const input=batch({language:'es',newsletter:true,subject:'<Title>',body:'**Hello** <b>there</b>',button_label:'Visit us',button_url:'https://example.org/'})
 assert.equal((await invoke('queue_batch',input)).data.queued,1)
 claimed=tables.sh_email_jobs.at(-1);claimed.status='sending'
 await processJob(db)
 assert.equal(claimed.status,'sent')
 assert.equal(sent.length,1)
 const {html,body}=sent[0]
 assert.ok(html.includes('&lt;Title&gt;')&&html.includes('<strong>Hello</strong>')&&!html.includes('<b>there'))
 assert.ok(body.includes('https://example.org/')&&html.includes('href="https://example.org/"'))
 const link='https://email.steadyhandsop.com/unsubscribe.html?lang=es#'+tables.sh_email_subscribers[0].unsubscribe_token
 assert.ok(body.includes(link)&&html.includes(link))
 assert.ok(html.includes('assets/logo.png')&&html.includes('assets/wordmark.png')&&html.includes('mailto:support@steadyhandsop.com'))
 assert.throws(()=>brandedMessage({...claimed,cc:'other@example.org'},token))
 assert.throws(()=>brandedMessage({...claimed,button_url:'javascript:alert(1)'},token))
 assert.throws(()=>brandedMessage(claimed))
})
test('saved bilingual templates never overwrite other languages and automation saves disabled',async()=>{
 const t={name:'Welcome',subject:'Welcome',body:'Hi {{first_name}}',preset_key:'welcome'}
 const a=await invoke('save_template',{...t,language:'en'})
 const b=await invoke('save_template',{...t,language:'es'})
 assert.ok(a.data.id&&b.data.id&&a.data.id!==b.data.id)
 assert.equal((await invoke('save_template',{...t,language:'en'})).data.id,a.data.id)
 const rule={name:'W',mailbox_email:mailbox,template_id:a.data.id,trigger_type:'incoming',delivery_mode:'auto',enabled:true}
 assert.equal((await invoke('save_rule',rule)).status,200)
 const r=tables.sh_email_automations[0]
 assert.equal(r.enabled,false)
 await addRuleJob(db,r,'test',optedIn,{}, {auto_reply:true})
 assert.equal(tables.sh_email_jobs.at(-1).status,'queued')
 assert.equal(tables.sh_email_jobs.at(-1).body,'Hi there')
 await addRuleJob(db,r,'another',optedIn,{first_name:'Jamie'},{auto_reply:true})
 const j=tables.sh_email_jobs.at(-1)
 assert.ok(j.branded&&j.auto_reply&&j.body==='Hi Jamie'&&j.status==='queued')
 for(const category of ['Authentication','Marketing']){
  const template_id=(await invoke('save_template',{...t,category,preset_key:category})).data.id
  assert.equal((await invoke('save_rule',{...rule,template_id})).status,400)
  if(category==='Authentication')assert.equal((await invoke('queue_batch',batch({template_id}))).status,400)
 }
})

test('mailbox access proxy only forwards the approved operations, role and input fields',async()=>{
 const data={operation:'list',role:'admin',password:'excluded'}
 assert.equal((await invoke('mailbox_access',data,'staff')).status,403)
 assert.equal((await invoke('mailbox_access',{operation:'delete_user'})).status,400)
 assert.deepEqual((await invoke('mailbox_access',data)).data,{users:[],mailboxes:[mailbox]})
 const edit={...data,operation:'set_permissions',user_id:crypto.randomUUID(),mailboxes:[mailbox]}
 assert.equal((await invoke('mailbox_access',edit)).status,200)
 assert.equal((await invoke('mailbox_access',{...edit,operation:'grant_access'})).status,200)
 assert.equal((await invoke('mailbox_access',{...edit,operation:'grant_access',mailboxes:[]})).status,400)
 assert.equal((await invoke('mailbox_access',{...edit,mailboxes:[]})).status,200)
 assert.equal((await invoke('mailbox_access',{...edit,mailboxes:['unknown@example.org']})).status,400)
 assert.equal((await invoke('mailbox_access',{...edit,operation:'create_user',email:'new@steadyhandsop.com',display_name:'Example'})).status,200)
})

test('mailbox manager paginates beyond 1,000, excludes existing accounts from new grants, and rechecks the actor',async()=>{
 const source=fs.readFileSync('supabase/functions/sh-email-manage-users/index.ts','utf8').replace(/^import.*\n/,'')
 let manager,granted=null
 const rows=Array.from({length:1001},(_,i)=>({user_id:crypto.randomUUID(),email:'test'+i+'@steadyhandsop.com',display_name:'Test',active:i===0,role:'user',team_role:'SALES',eligible:true,mailboxes:i===0?[mailbox]:[]}))
 const admin={...db,rpc(name,payload){
  if(name==='sh_email_access_directory'){
   assert.deepEqual(Object.keys(payload),['p_actor'])
   const q={order:()=>q,range:async(a,b)=>({data:rows.slice(a,b+1)})}
   return q
  }
  assert.equal(name,'sh_email_set_access')
  granted=payload
  return Promise.resolve({error:null})
 }}
 vm.runInNewContext(stripTypeScriptTypes(source,{mode:'transform'}),{...globals,Deno:{env:{get:()=>''},serve:f=>manager=f},createClient:()=>admin})
 const send=(input,id='admin')=>manager(new Request('https://example.invalid/',{method:'POST',headers:{Authorization:'Bearer '+id,'Content-Type':'application/json'},body:JSON.stringify(input)}))
 assert.equal((await send({action:'list'},'former')).status,403)
 const list=await(await send({action:'list'})).json()
 assert.equal(list.users.length,1)
 assert.equal(list.eligible.length,1000)
 assert.equal(list.eligible.at(-1).id,rows.at(-1).user_id)
 assert.equal(list.mailboxes[0].users[0].id,rows[0].user_id)
 const input={action:'grant_access',user_id:rows.at(-1).user_id,mailboxes:[mailbox]}
 assert.equal((await send({...input,mailboxes:[]})).status,400)
 assert.equal((await send(input)).status,200)
 assert.equal(granted.p_target,input.user_id)
 assert.equal(granted.p_actor,'admin')
 assert.equal(granted.p_action,'grant_access')
 assert.equal((await send({...input,action:'set_permissions',mailboxes:[]})).status,200)
 assert.equal(granted.p_mailboxes.length,0)
 assert.equal(granted.p_action,'set_permissions')
})

test('unsubscribe UI sends only on explicit confirmation and clears the fragment in English and Spanish',async()=>{
 const source=fs.readFileSync('unsubscribe.html','utf8').split('<script type="module">')[1].split('</script>')[0].replace(/^import .*$/m,'')
 for(const lang of ['en','es']){
  const button={hidden:true,addEventListener:(name,fn)=>button[name]=fn,querySelector:()=>({})}
  const p={},document={querySelector:s=>s==='button'?button:s==='p'?p:{},documentElement:{}}
  const calls=[],location={protocol:'https:',pathname:'/unsubscribe.html',hash:'#'+token,search:'?lang='+lang}
  const mock={
   document,location,project:'https://example.invalid',PUBLISHABLE_KEY:'test',URLSearchParams,
   fetch:async(url,opts)=>{calls.push({url,opts});return Response.json({ok:true})},
   history:{replaceState:(_,__,url)=>{location.url=url}}
  }
  vm.runInNewContext(source,mock)
  assert.equal(button.hidden,false)
  assert.equal(calls.length,0)
  await button.click()
  assert.equal(calls.length,1)
  const [{url,opts}]=calls
  assert.ok(!url.includes(token))
  assert.deepEqual(JSON.parse(opts.body),{action:'unsubscribe',token})
  assert.equal(button.hidden,true)
  assert.equal(location.url,location.pathname+location.search)
  assert.match(p.textContent,lang==='en'?/processed/:/procesado/)
  const invalid={...mock,location:{...location,hash:'#bad'}}
  vm.runInNewContext(source,invalid)
  assert.equal(button.hidden,true)
  assert.equal(calls.length,1)
 }
})

test('custom greeting, footer and fallback are rendered and unresolved fields cannot send',async()=>{
 const input=batch({subject:'{{greeting}} {{first_name}}',body:'{{greeting}} {{first_name}}, please send {{requested_information}}.',footer:'Questions? support@steadyhandsop.com {{footer_note}}',recipients:[{email:optedIn,variables:{greeting:'Good afternoon',requested_information:'the logo',footer_note:'Thank you'}}]})
 assert.equal((await invoke('queue_batch',input)).data.queued,1)
 const j=tables.sh_email_jobs.at(-1)
 assert.equal(j.body,'Good afternoon there, please send the logo.')
 assert.equal(j.footer,'Questions? support@steadyhandsop.com Thank you')
 const rendered=brandedMessage(j)
 assert.ok(rendered.html.includes('Good afternoon there')&&rendered.html.includes('Thank you')&&!rendered.html.includes('Unsubscribe'))
 assert.ok(rendered.body.includes('Questions? support@steadyhandsop.com Thank you'))
 assert.equal((await invoke('queue_batch',batch({footer:'{{missing_footer}}'}))).status,400)
});

test('Alert counts are admin-only, count only review and failed jobs and partition without duplication',async()=>{
 const original=tables.sh_email_jobs.splice(0);
 try{
 tables.sh_email_jobs.push({id:'1',status:'review',newsletter:false,automation_id:null},{id:'2',status:'failed',newsletter:false,automation_id:null},{id:'3',status:'review',newsletter:false,automation_id:'rule'},{id:'4',status:'failed',newsletter:true,automation_id:null},{id:'5',status:'sent',newsletter:false,automation_id:null},{id:'6',status:'draft',newsletter:false,automation_id:null},{id:'7',status:'uncertain',newsletter:false,automation_id:null});
 assert.equal((await invoke('alert_counts',{},'staff')).status,403);
 const r=await invoke('alert_counts');
 assert.equal(r.status,200);
 assert.deepEqual(r.data.counts,{'email-center.html':2,'email-automations.html':1,'newsletters.html':1});
 const attention=await invoke('state',{status:'attention'});assert.equal(attention.data.total,2);
 const automated=await invoke('state',{status:'attention',automated:true});assert.equal(automated.data.total,1);
 const newsletter=await invoke('state',{status:'attention',newsletter:true});assert.equal(newsletter.data.total,1);
 }finally{tables.sh_email_jobs.splice(0,tables.sh_email_jobs.length,...original)}
});

test('Library organization is private to the active admin and has revision conflict detection',async()=>{
 const prefs={favorites:['preset:google-review'],folders:['My check-ins'],placements:{'preset:google-review':'My check-ins'},tags:{'preset:google-review':['reviews']},recent:[],order:[]};
 const initial=await invoke('library_preferences',{},'admin',adminOrigin);
 assert.equal(initial.status,200);assert.equal(initial.data.revision,0);
 const saved=await invoke('save_library_preferences',{preferences:prefs,revision:0,user_id:'staff'},'admin',adminOrigin);
 assert.equal(saved.status,200);assert.equal(saved.data.revision,1);
 assert.equal(tables.sh_email_library_preferences[0].user_id,'admin');
 const stale=await invoke('save_library_preferences',{preferences:{...prefs,favorites:[]},revision:0},'admin',adminOrigin);
 assert.equal(stale.data.conflict,true);
 assert.equal((await invoke('library_preferences',{},'staff',emailOrigin)).status,403);
 assert.equal((await invoke('library_preferences',{},'former',adminOrigin)).status,403);
 const next=await invoke('save_library_preferences',{preferences:{...prefs,favorites:[]},revision:1},'admin',adminOrigin);
 assert.equal(next.data.revision,2);
});
test('Google review worker renders an inline QR only for the exact review URL',()=>{
 const j={recipient:'customer@example.org',subject:'Thank you!',body:'We appreciate your honest feedback 😁',button_label:'Leave a Google review',button_url:'https://g.page/r/CYNTfdjhAocZEBM/review',language:'en'};
 const output=brandedMessage(j);
 assert.match(output.html,/cid:steadyhands-google-review@steadyhandsop.com/);
 assert.ok(output.body.includes(j.button_url));
 assert.ok(!output.html.includes('Unsubscribe'));
 assert.ok(!brandedMessage({...j,button_url:'https://example.com'}).html.includes('cid:steadyhands-google-review@'));
 assert.match(mail,/multipart\/related/);
 assert.match(mail,/Content-ID: <steadyhands-google-review@steadyhandsop.com>/);
});

test('An optional emoji can be selected or cleared without unresolved variables reaching the queue',async()=>{
 for(const [choice,expected] of [['None','Thanks'],['','Thanks'],['😊','Thanks 😊']]){
  const res=await invoke('queue_batch',batch({body:'Thanks {{emoji}}',recipients:[{email:optedIn,variables:{emoji:choice}}]}));
  assert.equal(res.status,200);assert.equal(tables.sh_email_jobs.at(-1).body,expected);
 }
 const required=await invoke('queue_batch',batch({body:'Thanks {{required_field}}'}));
 assert.equal(required.status,400);
});
test('Forward source requires an active admin, returns attachments only on demand, and leaves the original untouched',async()=>{
 const sentId=crypto.randomUUID(),draftId=crypto.randomUUID(),queuedId=crypto.randomUUID(),authId=crypto.randomUUID(),authTemplate=crypto.randomUUID();
 const original={mailbox_email:mailbox,recipient:'original@example.org',cc:'visible@example.org',bcc:'private@example.org',subject:'Original',body:'Message',attachments:[{filename:'letter.pdf',mimeType:'application/pdf',base64:'QUJD'}],newsletter:false};
 const rows=[{...original,id:sentId,status:'sent'},{...original,id:draftId,status:'draft'},{...original,id:queuedId,status:'queued'},{...original,id:authId,status:'sent',template_id:authTemplate}];
 tables.sh_email_jobs.push(...rows);tables.sh_email_templates.push({id:authTemplate,category:'Authentication'});
 try{
  for(const user of ['staff','former',null])assert.ok([401,403].includes((await invoke('forward_source',{id:sentId},user,emailOrigin)).status));
  for(const id of [sentId,draftId]){
   const response=await invoke('forward_source',{id});assert.equal(response.status,200);
   const j=response.data.job;assert.equal(j.id,id);assert.equal(j.body,'Message');assert.equal(j.attachments[0].base64,'QUJD');assert.equal(j.attachments[0].filename,'letter.pdf');assert.ok(!('bcc' in j));assert.ok(!('template_id' in j));
  }
  assert.equal((await invoke('forward_source',{id:queuedId})).status,400);assert.equal((await invoke('forward_source',{id:authId})).status,400);
  assert.equal((await invoke('forward_source',{id:'not-a-uuid'})).status,400);
  const list=await invoke('state',{status:'sent'});assert.ok(list.data.jobs.every(j=>!('attachments' in j)));
  assert.deepEqual(rows.map(j=>j.status),['sent','draft','queued','sent']);assert.equal(rows[0].attachments.length,1);
 }finally{for(const row of rows)tables.sh_email_jobs.splice(tables.sh_email_jobs.indexOf(row),1);tables.sh_email_templates.splice(tables.sh_email_templates.findIndex(t=>t.id===authTemplate),1)}
});
