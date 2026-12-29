import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'
const source=readFileSync('supabase/functions/sh-mail/index.ts','utf8')
const client=readFileSync('mail.js','utf8')
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+a.length))
class MailFailure extends Error{constructor(code){super(code);this.code=code}}
test('IMAP FETCH selects only the requested UID, even after the literal',()=>{
  const ctx=vm.createContext({MailFailure})
  vm.runInContext(stripTypeScriptTypes(section('function fetchForUid(','async function getMail('))+';globalThis.select=fetchForUid',ctx)
  const wrong=new Uint8Array([1]),right=new Uint8Array([2])
  const parts=[{line:'* 1 FETCH (UID 812 BODY[] {1}',literal:wrong},{line:')'},{line:'* 2 FETCH (BODY[] {1}',literal:right},{line:' UID 811 FLAGS (\\Seen))'},{line:'a4 OK FETCH completed'}]
  assert.equal(ctx.select(parts,'811').literal,right)
  assert.match(ctx.select(parts,'811').text,/Seen/)
  assert.throws(()=>ctx.select(parts,'813'),/message_missing/)
})
test('missed UID reopens only the exact matching message identity',async()=>{
  let calls=[]
  const ctx=vm.createContext({MailFailure,canonicalMessageId:v=>String(v||'').replace(/^<|>$/g,''),classifyMailProblem:e=>e,
    getMail:async(mailbox,uid,folder)=>{calls.push([mailbox,uid,folder]);if(uid==='1')throw new MailFailure('message_missing');return {uid,messageId:'<target@example.com>'}},
    findCurrentUid:async(mailbox,folder,id)=>{assert.equal(mailbox,'own');assert.equal(folder,'Inbox');assert.equal(id,'target@example.com');return '811'}})
  vm.runInContext(stripTypeScriptTypes(section('async function getResolvedMail(','async function getMailCached('))+';globalThis.resolve=getResolvedMail',ctx)
  assert.equal((await ctx.resolve('own','1','Inbox','<target@example.com>')).uid,'811')
  assert.deepEqual(calls.map(c=>c[1]),['1','811'])
  await assert.rejects(ctx.resolve('own','1','Inbox',''),/message_missing/)
  ctx.getMail=async()=>({uid:'811',messageId:'<unrelated@example.com>'})
  await assert.rejects(ctx.resolve('own','1','Inbox','target@example.com'),/message_missing/)
})
test('cached message is used only after current provider identity verifies',async()=>{
  const saved={uid:'811',messageId:'<target@example.com>',body:'cached'}
  const ctx=vm.createContext({MailFailure,canonicalMessageId:v=>String(v||'').replace(/^<|>$/g,''),getCachedBody:async()=>saved,verifyCachedIdentity:async()=>({messageId:'<target@example.com>',seen:true,flagged:false}),classifyMailProblem:e=>e,findCurrentUid:async()=>{throw new MailFailure('message_missing')}})
  vm.runInContext(stripTypeScriptTypes(section('async function getMailCached(','async function getMatchingSavedCopy('))+';globalThis.get=getMailCached',ctx)
  const result=await ctx.get({},'own','811','Inbox','target@example.com')
  assert.equal(result.providerVerified,true);assert.equal(result.cached,true);assert.equal(result.seen,true)
  ctx.verifyCachedIdentity=async()=>({messageId:'<different@example.com>'})
  await assert.rejects(ctx.get({},'own','811','Inbox','target@example.com'),/message_missing/)
})
test('reader warnings are isolated from mailbox warnings and clear after a successful open',()=>{
  const networkBanner={};const navigator={onLine:true}
  const ctx=vm.createContext({networkBanner,navigator})
  const start=client.indexOf('function updateNetworkBanner()')
  const end=client.indexOf('async function setAppUnreadBadge',start)
  vm.runInContext('let mailboxWarning="",readerWarning="";'+client.slice(start,end)+';globalThis.setReader=setReaderWarning;globalThis.setMailbox=setMailboxWarning',ctx)
  ctx.setMailbox('Mailbox offline');ctx.setReader('Saved email warning')
  assert.equal(networkBanner.textContent,'Saved email warning')
  ctx.setReader('');assert.equal(networkBanner.textContent,'Mailbox offline')
  ctx.setMailbox('');assert.equal(networkBanner.hidden,true)
  navigator.onLine=false;ctx.setReader('other');assert.match(networkBanner.textContent,/offline/)
})
test('client keeps provider-resolved UID and does not mark unverified messages read',()=>{
  assert.match(client,/const resolvedUid=String\(data.uid\|\|uid\)/)
  assert.match(client,/key=resolvedKey;activeMessageId=key/)
  assert.match(client,/if\(!m.savedOnly&&!m.localOnly&&m.seen===false\)/)
  assert.match(client,/if\(m.savedOnly\)setReaderWarning/)
})
