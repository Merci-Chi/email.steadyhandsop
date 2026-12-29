import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'
const source=readFileSync('supabase/functions/sh-mail/index.ts','utf8')
test('ticket writer correlates support codes, only sends structured safe diagnostics and dedupes',async()=>{
  const src=source.slice(source.indexOf('const supportActions='),source.indexOf('function normalizeMailbox'))
  const context={console:{error(){}},AbortSignal,uuidPattern:/^[0-9a-f-]{36}$/i,mailProblemMessages:{message_missing:'',mail_unknown:''}}
  vm.createContext(context)
  vm.runInContext(stripTypeScriptTypes(src)+';globalThis.record=recordSupportTicket',context)
  let fields,options
  const db={from(name){assert.equal(name,'sh_email_support_tickets');return {upsert(row,opts){fields=row;options=opts;return {abortSignal:async()=>({error:null})}}}}}
  const ref='e45aa815-1000-4000-8000-000000000001'
  await context.record(db,ref,'get',{code:'message_missing',smtpStatus:null,stage:null,raw:'PRIVATE MESSAGE'},'test-user','kiara@steadyhandsop.com')
  assert.equal(fields.support_code,'E45AA815')
  assert.equal(fields.reference,ref)
  assert.equal(fields.priority,'low')
  assert.equal(fields.operation,'get')
  assert.equal(options.ignoreDuplicates,true)
  assert.equal(options.onConflict,'reference')
  assert.doesNotMatch(JSON.stringify(fields),/PRIVATE MESSAGE/)
  await context.record(db,ref,'secret-exfiltration',{code:'raw secret',smtpStatus:200,stage:'raw secret'},null,'')
  assert.equal(fields.error_code,'mail_unknown');assert.equal(fields.operation,'mail_request');assert.equal(fields.smtp_status,null);assert.equal(fields.stage,null)
  const failing={from(){throw Error('database down')}}
  await assert.doesNotReject(context.record(failing,ref,'get',{code:'message_missing',smtpStatus:null},null,''))
})
test('mail request and failed SMTP both create tickets; mailbox authorization precedes use',()=>{
  assert.match(source,/failure=logMailProblem\(attemptId,[\s\S]{0,400}await recordSupportTicket/)
  assert.match(source,/if\(supportAdmin&&supportUser\)await recordSupportTicket/)
  assert.ok(source.indexOf('You do not have access to this mailbox.')<source.indexOf('supportMailbox=mailbox'))
})
