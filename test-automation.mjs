import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
const mail=fs.readFileSync('supabase/functions/sh-mail/index.ts','utf8');
const source=mail.slice(mail.indexOf('function dbValue'),mail.indexOf('async function addRuleJob'));
const scope={Date,Intl};
vm.runInNewContext(stripTypeScriptTypes(source,{mode:'transform'})+';this.exports={fillTemplate,ruleMatches,automatedHeader,simpleAddress}',scope);
const {fillTemplate,ruleMatches,automatedHeader,simpleAddress}=scope.exports;
test('template values and unresolved placeholders',()=>{
 assert.equal(fillTemplate('Hello {{first_name}}, {{missing}}',{first_name:'Jamie'}),'Hello Jamie, {{missing}}');
 assert.equal(fillTemplate('{{sender}}',{}),'{{sender}}');
});
test('automatic loops, list and bulk mail are excluded',()=>{
 for(const h of [{'auto-submitted':'auto-replied'},{'list-id':'list.example'},{'list-unsubscribe':'<mailto:list@example.org>'},{precedence:'bulk'},{'return-path':'<>'},{'x-auto-response-suppress':'All'}])assert.equal(Boolean(automatedHeader(h)),true);
 assert.equal(Boolean(automatedHeader({'auto-submitted':'no'})),false);
 assert.equal(simpleAddress('staff@example.org'),true);assert.equal(simpleAddress('a@example.org\r\nBcc:x@example.org'),false);
});
test('rule timing and filters',()=>{
 const enabled_at=new Date(Date.now()-3600000).toISOString(),m={from:'client@example.org',subject:'Website request',date:new Date().toISOString()};
 const rule={enabled:true,enabled_at,trigger_type:'incoming',sender_match:'example.org',subject_match:'website'};
 assert.equal(ruleMatches(rule,m),true);
 assert.equal(ruleMatches({...rule,enabled:false},m),false);
 assert.equal(ruleMatches({...rule,subject_match:'phone'},m),false);
 assert.equal(ruleMatches({...rule,ends_at:new Date(Date.now()-1000).toISOString()},m),false);
 assert.equal(ruleMatches(rule,{...m,date:new Date(Date.now()-7200000).toISOString()}),false);
});
const tables={
 sh_email_mail_access:[{user_id:'owner',active:true,role:'admin'},{user_id:'staff',active:true,role:'user'}],
 sh_email_mailboxes:[{email:'sales@steadyhandsop.com',active:true},{email:'billing@steadyhandsop.com',active:true}],
 sh_email_mailbox_permissions:[{user_id:'staff',mailbox_email:'sales@steadyhandsop.com'}],
 sh_email_templates:[],sh_email_jobs:[],sh_email_automations:[],sh_email_events:[]
};
let serial=0,handler;
const clone=x=>JSON.parse(JSON.stringify(x));
const db={auth:{getUser:async t=>({data:{user:['owner','staff','outsider'].includes(t)?{id:t}:null},error:null})},from(table){
 const rows=tables[table]??(tables[table]=[]);let preds=[],operation='select',value,one=false;
 const q={select:()=>q,eq:(k,v)=>{preds.push(x=>x[k]===v);return q},in:(k,vs)=>{preds.push(x=>vs.includes(x[k]));return q},order:()=>q,limit:()=>q,maybeSingle:()=>{one=true;return q},single:()=>{one=true;return q},
 insert:v=>{operation='insert';value=v;return q},upsert:v=>{operation='insert';value=v;return q},update:v=>{operation='update';value=v;return q},
 then:(resolve,reject)=>{try{let list=rows.filter(x=>preds.every(p=>p(x)));if(operation==='insert'){const v={id:'job-'+(++serial),...value};rows.push(v);list=[v]}if(operation==='update')list.forEach(x=>Object.assign(x,value));resolve({data:clone(one?list[0]??null:list),error:null})}catch(e){reject(e)}}
 };return q
}};
const control=fs.readFileSync('supabase/functions/sh-email-control/index.ts','utf8').replace(/^import.*\n/,'');
vm.runInNewContext(stripTypeScriptTypes(control,{mode:'transform'}),{Deno:{env:{get:name=>name==='SH_EMAIL_EVENT_SECRET'?'s'.repeat(40):'mock'},serve:f=>handler=f},createClient:()=>db,Response,Request,Date,Intl,console,JSON});
const invoke=async(action,data={},token='owner',headers={})=>{const r=await handler(new Request('https://example.invalid',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...headers},body:JSON.stringify({action,...data})}));return {status:r.status,data:await r.json()}};
test('control denies unauthorized users, enforces assigned mailbox and queue approval',async()=>{
 assert.equal((await invoke('state',{},'outsider')).status,403);
 const staff=(await invoke('state',{},'staff')).data;
 assert.deepEqual(staff.mailboxes.map(m=>m.email),['sales@steadyhandsop.com']);
 assert.notEqual((await invoke('save_template',{name:'x',subject:'x',body:'x'},'staff')).status,200);
 assert.notEqual((await invoke('queue_message',{mailbox_email:'billing@steadyhandsop.com',recipient:'client@example.org'},'staff')).status,200);
 const created=await invoke('queue_message',{mailbox_email:'sales@steadyhandsop.com',recipient:'client@example.org',subject:'Hello',body:'Message',status:'review'},'staff');
 assert.equal(created.status,200);assert.equal(tables.sh_email_jobs.at(-1).status,'review');
 const id=created.data.id;
 assert.equal((await invoke('manage_job',{id,operation:'send_now'},'staff')).status,200);
 assert.equal(tables.sh_email_jobs.at(-1).status,'queued');
 assert.notEqual((await invoke('event',{external_id:'abc',source:'portal',event_type:'payment',recipient:'client@example.org',mailbox_email:'sales@steadyhandsop.com'})).status,200);
});
