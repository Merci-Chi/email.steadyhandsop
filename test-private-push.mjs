import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {readFileSync} from 'node:fs'
test('push and local message ignore all supplied content',async()=>{
  const listeners={}, notifications=[]
  const self={addEventListener:(name,fn)=>listeners[name]=fn,registration:{showNotification:(title,options)=>{notifications.push({title,options});return Promise.resolve()}}}
  vm.runInNewContext(readFileSync('service-worker.js','utf8'),{self})
  let event={data:{json:()=>({title:'private sender',body:'private body',url:'https://invalid.test'})},waitUntil:p=>p}
  await listeners.push(event)
  await listeners.message({data:{type:'SHOW_NOTIFICATION',title:'private sender',body:'private subject'},waitUntil:p=>p})
  assert.equal(notifications.length,2)
  for(const n of notifications){assert.equal(n.title,'Steady Hands Email');assert.equal(n.options.body,'You have a new email.');assert.equal(n.options.data.url,'/mail.html');assert.equal(n.options.tag,'sh-email-mail')}
})
test('background notification function never fetches email content',()=>{
  const source=readFileSync('supabase/functions/sh-email-push-cron/index.ts','utf8')
  assert.match(source,/STATUS "INBOX" \(UIDVALIDITY UIDNEXT\)/)
  assert.doesNotMatch(source,/UID FETCH|BODY\.PEEK|HEADER\.FIELDS|message\.subject/)
  assert.match(source,/PRIVATE_SIGNAL = 'new-email'/)
  assert.match(source,/crypto\.subtle\.verify/)
  assert.match(source,/roles\.has\(row\.user_id\)/)
  assert.match(source,/safeEndpoint\(row\.endpoint\)/)
})
