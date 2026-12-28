import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4'
import {URL,PUBLISHABLE_KEY} from './config.js'
if(location.hostname==="email.steadyhandsop.com"&&location.protocol!=="https:")throw new Error("Secure email origin required")
const supabase=createClient(URL,PUBLISHABLE_KEY)
const content=document.getElementById('workflowContent'),status=document.getElementById('workflowStatus'),dialog=document.getElementById('workflowDialog'),modal=document.getElementById('workflowDialogContent')
const page=document.querySelector('[data-page]').dataset.page
const esc=(v='')=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const fmt=d=>d?new Date(d).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}):'—'
const local=d=>{const x=new Date(d||Date.now());return new Date(x.getTime()-x.getTimezoneOffset()*60000).toISOString().slice(0,16)}
const pill=(label,key=label)=>'<span class="workflow-status-pill pill-'+esc(key)+'">'+esc(label.replaceAll('_',' '))+'</span>'
let state={isAdmin:false,mailboxes:[],templates:[],rules:[],jobs:[]},filter='all'
const triggers={incoming:'Auto reply',event:'Business event',followup:'Follow-up event',scheduled:'Scheduled',recurring:'Recurring'}
const modes={auto:'Send automatically',review:'Require review',draft:'Create draft'}
async function call(action,data={}){
 const {data:{session}}=await supabase.auth.getSession();if(!session?.access_token){location.replace('index.html');throw Error('Sign in required')}
 const res=await fetch(URL+'/functions/v1/sh-email-control',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':PUBLISHABLE_KEY},body:JSON.stringify({action,...data})})
 const val=await res.json().catch(()=>({error:'Unexpected server response'}));if(!res.ok)throw Error(val.error||'Request failed');return val
}
function message(msg='',error=false){status.textContent=msg;status.classList.toggle('error',error)}
async function refresh(){message('Loading…');try{state=await call('state');render();message()}catch(e){message(e.message,true);content.innerHTML='<div class="workflow-panel workflow-empty">Unable to load the email workspace. Check that the database migrations and functions are deployed.</div>'}}
document.getElementById('refreshWorkflow').onclick=refresh
function opts(items,selected){return items.map(([value,label])=>'<option value="'+esc(value)+'" '+(String(selected)===String(value)?'selected':'')+'>'+esc(label)+'</option>').join('')}
function mailboxOpts(v){return opts(state.mailboxes.filter(x=>x.active).map(x=>[x.email,x.display_name?x.display_name+' — '+x.email:x.email]),v)}
function templateOpts(v){return opts(state.templates.filter(x=>!x.archived).map(x=>[x.id,x.name]),v)}
function btn(label,action,id='',kind='secondary'){return '<button class="'+kind+'" type="button" data-action="'+esc(action)+'" data-id="'+esc(id)+'">'+esc(label)+'</button>'}
function field(label,name,value='',type='text',extra=''){return '<label>'+esc(label)+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+extra+'></label>'}
function select(label,name,options){return '<label>'+esc(label)+'<select name="'+name+'">'+options+'</select></label>'}
function area(label,name,value){return '<label>'+esc(label)+'<textarea name="'+name+'" required>'+esc(value)+'</textarea></label>'}
function form(title,body,onSave,submit='Save'){
 modal.innerHTML='<div class="dialog-head"><h2>'+esc(title)+'</h2><button class="secondary" type="button" id="closeDialog">Close</button></div><div class="dialog-body"><form class="workflow-form">'+body+'<div id="formMessage" role="status" class="workflow-status"></div><div class="dialog-footer"><button class="secondary" type="button" id="cancelDialog">Cancel</button><button class="primary" type="submit">'+esc(submit)+'</button></div></form></div>'
 dialog.showModal()
 modal.querySelector('#closeDialog').onclick=modal.querySelector('#cancelDialog').onclick=()=>dialog.close()
 const f=modal.querySelector('form')
 f.onsubmit=async e=>{e.preventDefault();const button=f.querySelector('[type=submit]');button.disabled=true;try{await onSave(Object.fromEntries(new FormData(f)),f);dialog.close();await refresh()}catch(e){const m=f.querySelector('#formMessage');m.textContent=e.message;m.classList.add('error')}finally{button.disabled=false}}
 return f
}
const dateVal=v=>v?new Date(v).toISOString():null
function render(){
 if(page==='templates'){
  content.innerHTML='<div class="workflow-actions"><div class="workflow-tabs">'+btn('Active','filter','all')+btn('Archived','filter','archived')+'</div>'+(state.isAdmin?btn('+ Create template','new-template','','primary'):'')+'</div><div class="workflow-panel">'+(state.templates.filter(t=>filter==='archived'?t.archived:!t.archived).map(t=>'<div class="workflow-row"><div><strong>'+esc(t.name)+'</strong><small>'+esc(t.category)+' · '+esc(t.subject)+'</small></div><div class="workflow-buttons">'+btn('Preview','preview-template',t.id)+(state.isAdmin?btn('Edit','edit-template',t.id)+btn(t.archived?'Restore':'Archive','archive-template',t.id):'')+(!t.archived?btn('Use','use-template',t.id,'primary'):'')+'</div></div>').join('')||'<div class="workflow-empty">No templates here yet.</div>')+'</div>'
 }else if(page==='automations'){
  if(!state.isAdmin){content.innerHTML='<div class="workflow-panel">Only email administrators can manage automations.</div>';return}
  content.innerHTML='<div class="workflow-actions"><div class="workflow-tabs">'+btn('All','filter','all')+btn('Auto replies','filter','incoming')+btn('Business events','filter','event')+btn('Follow-ups','filter','followup')+btn('Scheduled','filter','scheduled')+btn('Recurring','filter','recurring')+'</div>'+btn('+ Create automation','new-rule','','primary')+'</div><div class="workflow-panel">'+(state.rules.filter(r=>filter==='all'||r.trigger_type===filter).map(r=>'<div class="workflow-row"><div><strong>'+esc(r.name)+'</strong><small>'+esc(triggers[r.trigger_type])+' · '+esc(r.mailbox_email)+' · '+esc(modes[r.delivery_mode])+'</small></div><div class="workflow-buttons">'+pill(r.enabled?'Enabled':'Disabled',r.enabled?'enabled':'disabled')+btn(r.enabled?'Disable':'Enable','toggle-rule',r.id)+btn('Edit','edit-rule',r.id)+btn('Delete','delete-rule',r.id,'danger')+'</div></div>').join('')||'<div class="workflow-empty">No automations yet. Create a template and connect your mailbox to get started.</div>')+'</div>'
 }else if(page==='queue'){
  const count=s=>state.jobs.filter(j=>j.status===s).length
  content.innerHTML='<div class="workflow-stats"><div class="workflow-stat"><span>Needs review</span><strong>'+count('review')+'</strong></div><div class="workflow-stat"><span>Scheduled</span><strong>'+count('queued')+'</strong></div><div class="workflow-stat"><span>Failed / uncertain</span><strong>'+(count('failed')+count('uncertain'))+'</strong></div></div><div class="workflow-actions"><div class="workflow-tabs">'+['all','review','draft','queued','sent','failed','uncertain','cancelled'].map(s=>btn(s==='all'?'All':s==='queued'?'Scheduled':s[0].toUpperCase()+s.slice(1),'filter',s)).join('')+'</div>'+btn('+ New email','new-job','','primary')+'</div><div class="workflow-panel">'+(state.jobs.filter(j=>filter==='all'||j.status===filter).map(j=>'<div class="workflow-row"><div><strong>'+esc(j.subject||'(No subject)')+'</strong><small>'+esc(j.mailbox_email)+' → '+esc(j.recipient)+'</small><small>'+esc(fmt(j.due_at))+(j.error?' · '+esc(j.error):'')+'</small></div><div class="workflow-buttons">'+pill(j.status==='queued'?'Scheduled':j.status,j.status)+btn('Preview','preview-job',j.id)+(['review','draft','queued'].includes(j.status)?btn('Edit','edit-job',j.id)+btn('Send now','send-now',j.id,'primary')+(j.status!=='queued'?btn('Approve / schedule','approve',j.id):'')+btn('Cancel','cancel-job',j.id,'danger'):'')+'</div></div>').join('')||'<div class="workflow-empty">No messages in this view.</div>')+'</div>'
 }else{
  content.innerHTML='<div class="workflow-actions"><strong>Connected mailboxes</strong>'+(state.isAdmin?btn('+ Add mailbox','new-mailbox','','primary'):'')+'</div><div class="workflow-panel">'+(state.mailboxes.map(m=>'<div class="workflow-row"><div><strong>'+esc(m.display_name||m.email)+'</strong><small>'+esc(m.email)+' · '+esc(m.provider)+' · '+esc(m.checked_at?fmt(m.checked_at):'Not verified')+'</small></div><div class="workflow-buttons">'+pill(m.active?m.connection_status:'Disabled',m.active?m.connection_status:'disabled')+(state.isAdmin?btn('Test IMAP','test-mailbox',m.email)+btn('Edit','edit-mailbox',m.email):'')+'</div></div>').join('')||'<div class="workflow-empty">No mailboxes connected.</div>')+'</div><div class="workflow-panel"><h2>Provider setup</h2><p>Hostinger and other TLS IMAP/SMTP providers use server-only credentials. Google Workspace can use an authorized app password when the account permits it. Microsoft 365 modern OAuth and full Google OAuth mailbox access require a separate authorization implementation; they are not represented as connected.</p><p>After saving the mailbox, provision the real provider account and configure its dedicated secrets in Supabase, then run Test IMAP. Send a separate test message to verify SMTP.</p></div>'
 }
 for(const b of content.querySelectorAll('[data-action="filter"]'))b.setAttribute('aria-pressed',String(b.dataset.id===filter))
}
function templateEditor(t={}){
 const f=form(t.id?'Edit template':'Create template',field('Template name','name',t.name,'text','required maxlength="120"')+field('Category','category',t.category||'General')+field('Subject','subject',t.subject,'text','required maxlength="500"')+area('Email body (plain text)','body',t.body||'')+'<p class="hint">Variables: {{first_name}}, {{sender}}, {{recipient_email}}, {{mailbox_email}}, {{original_subject}}, or values supplied by a business event. Unresolved variables require manual review.</p><div class="preview" id="templatePreview"></div>',async v=>call('save_template',{...v,id:t.id}))
 function preview(){f.querySelector('#templatePreview').textContent=f.elements.subject.value+'\n\n'+f.elements.body.value}f.addEventListener('input',preview);preview()
}
function ruleEditor(r={}){
 const f=form(r.id?'Edit automation':'Create automation',field('Automation name','name',r.name,'text','required maxlength="120"')+select('Trigger','trigger_type',opts(Object.entries(triggers),r.trigger_type||'incoming'))+select('Sending mailbox','mailbox_email',mailboxOpts(r.mailbox_email))+select('Template','template_id',templateOpts(r.template_id))+
 '<div data-conditional="incoming">'+field('Sender contains (optional)','sender_match',r.sender_match)+field('Subject contains (optional)','subject_match',r.subject_match)+field('Reply cooldown (hours)','cooldown_hours',r.cooldown_hours||24,'number','min="1" max="8760"')+'<label class="check"><input name="outside_hours" type="checkbox" '+(r.outside_hours?'checked':'')+'> Only outside business hours</label><div class="two">'+field('Business starts (hour)','business_start',r.business_start??9,'number','min="0" max="23"')+field('Business ends (hour)','business_end',r.business_end??17,'number','min="1" max="24"')+'</div></div>'+
 '<div data-conditional="event,followup">'+field('Exact event type','event_type',r.event_type)+'<p class="hint">An authorized external system must submit this event; follow-up events should be emitted only after checking that no reply was received.</p></div>'+
 '<div data-conditional="scheduled,recurring">'+field('Recipient','recipient',r.recipient,'email')+field('First send (local time)','next_run_at',r.next_run_at?local(r.next_run_at):'','datetime-local')+'<div data-conditional="recurring">'+field('Repeat interval (minutes)','recurrence_minutes',r.recurrence_minutes||1440,'number','min="60"')+'</div></div>'+
 '<div class="two">'+field('Delay (minutes)','delay_minutes',r.delay_minutes||0,'number','min="0"')+select('Delivery method','delivery_mode',opts(Object.entries(modes),r.delivery_mode||'review'))+'</div>'+field('Business-hours timezone','timezone',r.timezone||'America/Los_Angeles')+'<div class="two">'+field('Active from (optional)','starts_at',r.starts_at?local(r.starts_at):'','datetime-local')+field('Active until (optional)','ends_at',r.ends_at?local(r.ends_at):'','datetime-local')+'</div><p class="workflow-guide">Automations are saved disabled. Enable them only after you review the rule. New mail only; automatic, mailing-list, and internal mailbox messages are excluded.</p>',
 async v=>{if(!v.mailbox_email||!v.template_id)throw Error('Connect a mailbox and create a template first.');await call('save_rule',{...v,id:r.id,outside_hours:v.outside_hours==='on',starts_at:dateVal(v.starts_at),ends_at:dateVal(v.ends_at),next_run_at:dateVal(v.next_run_at)})})
 function toggle(){f.querySelectorAll('[data-conditional]').forEach(d=>d.hidden=!d.dataset.conditional.split(',').includes(f.elements.trigger_type.value))}f.elements.trigger_type.onchange=toggle;toggle()
}
function jobEditor(j={},template){
 form(j.id?'Edit queued message':'New outgoing email',(j.id?'<p class="workflow-guide">From: '+esc(j.mailbox_email)+'</p>':select('From','mailbox_email',mailboxOpts(j.mailbox_email)))+field('To','recipient',j.recipient,'text',j.auto_reply?'readonly':'required')+(!j.id?'<div class="two">'+field('Cc','cc','')+field('Bcc','bcc','')+'</div>':'')+field('Subject','subject',j.subject||template?.subject||'','text','maxlength="500"')+area('Message','body',j.body||template?.body||'')+field('Send time (local browser time)','due_at',local(j.due_at||Date.now()+60000),'datetime-local','required')+(!j.id?select('Delivery','status',opts([['review','Require approval'],['queued','Schedule'],['draft','Save draft']],'review')):''),
 async v=>{const due_at=dateVal(v.due_at);if(j.id)await call('manage_job',{...v,id:j.id,operation:'edit',expected_updated_at:j.updated_at,due_at});else await call('queue_message',{...v,due_at})})
}
function mailboxEditor(m={}){
 form(m.email?'Edit mailbox':'Register mailbox',field('Email address','email',m.email,'email',m.email?'readonly required':'required')+field('Display name','display_name',m.display_name)+select('Provider','provider',opts([['hostinger','Hostinger IMAP/SMTP'],['google','Google Workspace (app password)'],['other','Other TLS IMAP/SMTP']],m.provider||'hostinger'))+'<label class="check"><input name="active" type="checkbox" '+(m.active!==false?'checked':'')+'> Active</label><p class="workflow-guide">Configure per-mailbox server secrets separately. This form registers access; it does not create the actual email address at your provider.</p>',async v=>call('save_mailbox',{...v,active:v.active==='on'}))
}
function preview(title,details,body){modal.innerHTML='<div class="dialog-head"><h2>'+esc(title)+'</h2><button class="secondary" id="closeDialog">Close</button></div><div class="dialog-body"><p>'+esc(details)+'</p><div class="workflow-form"><div class="preview">'+esc(body)+'</div></div></div>';dialog.showModal();modal.querySelector('#closeDialog').onclick=()=>dialog.close()}
content.onclick=async e=>{
 const b=e.target.closest('button[data-action]');if(!b)return
 const id=b.dataset.id,a=b.dataset.action,t=state.templates.find(x=>x.id===id),r=state.rules.find(x=>x.id===id),j=state.jobs.find(x=>x.id===id),m=state.mailboxes.find(x=>x.email===id)
 try{
 if(a==='filter'){filter=id;render();return}
 if(a==='new-template'||a==='edit-template'){templateEditor(t);return}
 if(a==='preview-template'){preview(t.name,t.subject,t.body);return}
 if(a==='use-template'){jobEditor({},t);return}
 if(a==='new-rule'||a==='edit-rule'){ruleEditor(r);return}
 if(a==='new-job'||a==='edit-job'){jobEditor(j);return}
 if(a==='preview-job'){preview(j.subject,j.mailbox_email+' → '+j.recipient,j.body);return}
 if(a==='new-mailbox'||a==='edit-mailbox'){mailboxEditor(m);return}
 b.disabled=true
 if(a==='archive-template')await call('archive_template',{id,archived:!t.archived})
 if(a==='toggle-rule'){if(!r.enabled&&!confirm('Enable this automation? It can generate outgoing emails according to its delivery mode.'))return;await call('toggle_rule',{id,enabled:!r.enabled})}
 if(a==='delete-rule'){if(!confirm('Delete this automation?'))return;await call('delete_rule',{id})}
 if(['send-now','approve','cancel-job'].includes(a)){const operation={'send-now':'send_now','approve':'approve','cancel-job':'cancel'}[a];if(!confirm(operation==='cancel'?'Cancel this message?':'Approve this outgoing message?'))return;await call('manage_job',{id,operation,expected_updated_at:j.updated_at})}
 if(a==='test-mailbox'){
  const {data:{session}}=await supabase.auth.getSession();const res=await fetch(URL+'/functions/v1/sh-mail',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':PUBLISHABLE_KEY},body:JSON.stringify({action:'connection_test',mailbox_email:id})})
  const x=await res.json();if(!res.ok)throw Error(x.error||'Test failed')
 }
 await refresh()
 }catch(e){message(e.message,true)}finally{b.disabled=false}
}
refresh()
