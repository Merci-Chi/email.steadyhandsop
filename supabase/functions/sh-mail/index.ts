import PostalMime from 'npm:postal-mime@2.4.3'

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'



const ALLOWED_ORIGIN = 'https://email.steadyhandsop.com'

const DOMAIN = '@steadyhandsop.com'

const encoder = new TextEncoder()



const cors = {

  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,

  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',

  'Access-Control-Allow-Methods': 'POST, OPTIONS'

}



function json(body: unknown, status = 200) {

  return new Response(JSON.stringify(body), {

    status,

    headers: { ...cors, 'Content-Type': 'application/json' }

  })

}



// Stable, non-sensitive diagnostics. The client never receives raw provider
// replies, database errors, credentials, recipient addresses or stack traces.
class MailFailure extends Error {
  constructor(public code:string,public smtpStatus:number|null=null,public stage:string|null=null){
    super(code);this.name='MailFailure'
  }
}
const mailProblemMessages:Record<string,string>={
  mailbox_auth:'The mail provider could not sign in to this mailbox. Please contact your email administrator. Your website password is not the problem.',
  mailbox_setup:'This mailbox is not set up on the mail server. Please contact your email administrator.',
  mail_timeout:'The mail server took too long to respond. Check your internet connection and try again.',
  mail_connection:'Could not connect to the mail server. Please try again in a moment.',
  mail_busy:'The mail server is temporarily busy. Wait a few minutes and try again.',
  invalid_recipient:'Check the To, Cc and Bcc addresses. At least one valid email address is required.',
  recipient_rejected:'The mail server rejected a recipient address. Check the email addresses and try again.',
  sender_rejected:'The mail server rejected the sending mailbox. Contact your email administrator.',
  message_rejected:'The mail server refused the message. Check its contents and attachments, or contact your email administrator.',
  attachment_too_large:'The server reported a message size or storage limit. Reduce attachments (12 MB total limit) and try again.',
  attachment_missing:'An attachment is not fully saved or is no longer available. Reattach the file or open the saved copy.',
  message_missing:'This email may have been moved or deleted. Refresh your mailbox and try again.',
  backup_unavailable:'The mail server could not safely record the request. Try again when your connection is stable.',
  invalid_request:'The mail request could not be completed. Refresh the page and try again.',
  mail_unknown:'The mail service could not complete this request. Try again in a moment. If it continues, contact your email administrator.'
}
function classifyMailProblem(error:unknown){
  if(error instanceof MailFailure)return error
  const msg=error instanceof Error?error.message:String((error as any)?.message||'')
  if(/AUTHENTICATIONFAILED|authentication failed|mailbox password rejected|authentication credentials invalid|535\b/i.test(msg))return new MailFailure('mailbox_auth')
  if(/not provisioned|missing secret/i.test(msg))return new MailFailure('mailbox_setup')
  if(/invalid recipient|enter at least one recipient/i.test(msg))return new MailFailure('invalid_recipient')
  if(/attachments can total|attachment size exceeds|message too large/i.test(msg))return new MailFailure('attachment_too_large')
  if(/attachment not found|complete attachment backup|invalid attachment backup/i.test(msg))return new MailFailure('attachment_missing')
  if(/message not found/i.test(msg))return new MailFailure('message_missing')
  if(/safely record|send identifier already in use/i.test(msg))return new MailFailure('backup_unavailable')
  if(/invalid (send receipt|draft) identifier/i.test(msg))return new MailFailure('invalid_request')
  if(/timed out|timeout|deadline exceeded/i.test(msg))return new MailFailure('mail_timeout')
  if(/connection|network|dns|tls|socket|ECONN|broken pipe|connection closed/i.test(msg))return new MailFailure('mail_connection')
  if(/SMTP/i.test(msg))return new MailFailure('message_rejected')
  return new MailFailure('mail_unknown')
}
function smtpProblem(stage:string,status:number){
  const code=status===552?'attachment_too_large':
    status>=400&&status<500?'mail_busy':
    stage==='authenticate'?'mailbox_auth':
    stage==='recipient'?'recipient_rejected':
    stage==='sender'?'sender_rejected':
    stage==='greeting'?'mail_connection':'message_rejected'
  return new MailFailure(code,status,stage)
}
function logMailProblem(ref:string,action:string,error:unknown,mailbox?:string){
  const problem=classifyMailProblem(error)
  // Never print SMTP commands or provider response bodies (auth commands can
  // include credentials, replies can include addresses).
  console.error('Mail operation failed',JSON.stringify({ref,action,mailbox:mailbox||null,code:problem.code,
    smtpStatus:problem.smtpStatus,stage:problem.stage,errorName:error instanceof Error?error.name:'DatabaseError',
    databaseCode:typeof (error as any)?.code==='string'&&/^[A-Z0-9]{5}$/.test((error as any).code)?(error as any).code:null}))
  return problem
}

// Store the exact support-code correlation without exposing message content.
// Failure to write diagnostics must never change a successful mail delivery.
const supportActions=new Set(['mail_request','mailboxes','all_inboxes','all_counts','recover_sent','connection_test','list','counts','get','get_attachment','mark_read','mark_unread','star','unstar','archive','move','delete','sync_draft','sync_sent','send_status','send','worker'])
const supportStages=new Set(['greeting','authenticate','sender','recipient','message','data','connect','transmit','quit'])
async function recordSupportTicket(admin:AdminClient,ref:string,action:string,problem:MailFailure,userId:string|null,mailbox:string){
  if(!uuidPattern.test(ref))return
  try{
    const code=Object.hasOwn(mailProblemMessages,problem.code)?problem.code:problem.code==='delivery_unknown'?'delivery_unknown':'mail_unknown'
    const priority=['mailbox_auth','mailbox_setup','backup_unavailable','delivery_unknown'].includes(code)?'high':
      ['message_missing','invalid_recipient','invalid_request','attachment_missing'].includes(code)?'low':'normal'
    const {error}=await admin.from('sh_email_support_tickets').upsert({
      reference:ref,support_code:ref.slice(0,8).toUpperCase(),source:'server',
      error_code:code,operation:supportActions.has(action)?action:'mail_request',
      reporter_user_id:userId,mailbox_email:mailbox||null,
      smtp_status:problem.smtpStatus!==null&&problem.smtpStatus>=400&&problem.smtpStatus<=599?problem.smtpStatus:null,
      stage:problem.stage&&supportStages.has(problem.stage)?problem.stage:null,priority
    },{onConflict:'reference',ignoreDuplicates:true}).abortSignal(AbortSignal.timeout(3000))
    if(error)console.error('Support ticket write failed',ref)
  }catch{console.error('Support ticket write failed',ref)}
}

function normalizeMailbox(value: unknown) {

  const email = String(value || '').trim().toLowerCase()

  return email.endsWith(DOMAIN) ? email : ''

}



function mailSetting(mailbox:string,setting:string,fallback:string){
  const suffix=mailbox.split('@')[0].toUpperCase().replace(/[^A-Z0-9]+/g,'_')
  return Deno.env.get('SH_MAIL_'+setting+'_'+suffix)||Deno.env.get('SH_MAIL_'+setting)||fallback
}
function secretName(mailbox: string) {


  return `SH_MAIL_PASSWORD_${mailbox.split('@')[0].toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`

}



const preferredMailPassword=new Map<string,string>()
const imapAuthRetryAfter=new Map<string,number>()
function credentials(mailbox: string) {

  const password =

    preferredMailPassword.get(mailbox) || Deno.env.get(secretName(mailbox))



  if (!password) {

    throw new MailFailure('mailbox_setup')

  }



  return { user: mailbox, password }

}



class Reader {

  conn: Deno.Conn

  buffer = new Uint8Array(0)

  decoder = new TextDecoder()



  constructor(conn: Deno.Conn) {

    this.conn = conn

  }



  async fill() {

    const chunk = new Uint8Array(8192)

    const n = await this.conn.read(chunk)

    if (n === null) throw new Error('Connection closed')



    const next = new Uint8Array(this.buffer.length + n)

    next.set(this.buffer)

    next.set(chunk.subarray(0, n), this.buffer.length)

    this.buffer = next

  }



  async line() {

    while (true) {

      for (let i = 0; i + 1 < this.buffer.length; i++) {

        if (this.buffer[i] === 13 && this.buffer[i + 1] === 10) {

          const text = this.decoder.decode(this.buffer.subarray(0, i))

          this.buffer = this.buffer.subarray(i + 2)

          return text

        }

      }

      await this.fill()

    }

  }



  async bytes(n: number) {

    while (this.buffer.length < n) await this.fill()

    const out = this.buffer.slice(0, n)

    this.buffer = this.buffer.subarray(n)

    return out

  }

}



function quote(value: string) {

  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

}



async function writeAll(conn: Deno.Conn, bytes: Uint8Array) {
  let offset=0
  while(offset<bytes.length){
    const n=await conn.write(bytes.subarray(offset))
    if(n<=0)throw new Error('Mail connection closed while writing.')
    offset+=n
  }
}
async function writeLine(conn: Deno.Conn, line: string) {
  await writeAll(conn,encoder.encode(line+'\r\n'))
}
async function connectMailTls(hostname:string,port:number,ms=15000) {
  let expired=false
  let timer:ReturnType<typeof setTimeout>|undefined
  const connection=Deno.connectTls({hostname,port}).then(conn=>{
    if(expired){try{conn.close()}catch{};throw new Error('Mail connection timed out.')}
    return conn
  })
  try{return await Promise.race([connection,new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{expired=true;reject(new Error('Mail connection timed out.'))},ms)
  })])}finally{clearTimeout(timer)}
}



function cleanHeader(value: unknown) {

  return String(value || '').replace(/[\r\n]+/g, ' ').trim()

}



function parseRecipientList(value: unknown) {

  return String(value || '')

    .split(',')

    .map(v => v.trim())

    .filter(Boolean)

}



function validEmail(email: string) {

  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)

}



function uniqueEmails(values: string[]) {

  return [...new Map(

    values

      .map(v => v.trim())

      .filter(Boolean)

      .map(v => [v.toLowerCase(), v])

  ).values()]

}



function addressList(value: any) {

  if (!value) return ''

  if (Array.isArray(value)) {

    return value.map(item => item?.address || '').filter(Boolean).join(', ')

  }

  if (typeof value === 'object') return value.address || ''

  return String(value)

}



function wrapBase64(value: string) {

  return String(value || '').replace(/\s+/g, '').match(/.{1,76}/g)?.join('\r\n') || ''

}



function safeFilename(value: unknown) {

  return String(value || 'Attachment').replace(/[\r\n"]/g, ' ').trim() || 'Attachment'

}



async function smtpRead(reader: Reader) {

  const lines: string[] = []

  let code = 0



  while (true) {

    const line = await reader.line()

    lines.push(line)



    if (/^\d{3}[ -]/.test(line)) {

      code = Number(line.slice(0, 3))

      if (line[3] === ' ') break

    }

  }



  return { code, lines }

}



async function smtpCmd(

  conn: Deno.Conn,

  reader: Reader,

  command: string,

  acceptedCodes: number[],
  stage: string

) {

  let result
  try {await writeLine(conn, command);result=await smtpRead(reader)}catch(error){const failure=classifyMailProblem(error);throw new MailFailure(failure.code,failure.smtpStatus,stage)}



  if (!acceptedCodes.includes(result.code)) {

    throw smtpProblem(stage,result.code)

  }



  return result

}



// SMTP delivers the email but does not automatically create an IMAP Sent copy.
// Write the exact MIME message to the sender's IMAP Sent folder after SMTP succeeds.
function isImapAuthRejected(error:unknown){
  return error instanceof Error&&/AUTHENTICATIONFAILED|authentication failed|mailbox password rejected/i.test(error.message)
}
async function loginImap(mailbox:string){
  const primary=credentials(mailbox).password
  if((imapAuthRetryAfter.get(mailbox)||0)>Date.now())throw new Error('Hostinger mailbox password rejected. Check '+secretName(mailbox)+' in Supabase Secrets.')
  const legacy=null as string|null
  const candidates=[primary,...(legacy&&legacy!==primary?[legacy]:[])]
  let lastError:unknown
  for(const password of candidates){
    const conn=await connectMailTls(mailSetting(mailbox,'IMAP_HOST','imap.hostinger.com'),Number(mailSetting(mailbox,'IMAP_PORT','993')))
    const reader=new Reader(conn)
    const timer=setTimeout(()=>{try{conn.close()}catch{}},15000)
    try{
      if(!(await reader.line()).startsWith('* OK'))throw new Error('IMAP connection failed')
      await imapCmd(conn,reader,'mlogin',`LOGIN ${quote(mailbox)} ${quote(password)}`)
      preferredMailPassword.set(mailbox,password)
      imapAuthRetryAfter.delete(mailbox)
      if(password!==primary)console.log('IMAP authenticated using existing legacy mailbox secret:',mailbox)
      return {conn,reader}
    }catch(error){
      lastError=error
      try{conn.close()}catch{}
      if(!isImapAuthRejected(error))throw error
    }finally{clearTimeout(timer)}
  }
  imapAuthRetryAfter.set(mailbox,Date.now()+60000)
  preferredMailPassword.delete(mailbox)
  console.error('Hostinger IMAP authentication rejected for mailbox:',mailbox)
  throw new Error('Hostinger mailbox password rejected for '+mailbox+'. Check '+secretName(mailbox)+' in Supabase Secrets.')
}
async function withImapMirror<T>(mailbox:string,folder:string,fn:(conn:Deno.Conn,reader:Reader,selected:string,flags:string)=>Promise<T>){
  const {conn,reader}=await loginImap(mailbox)
  const timer=setTimeout(()=>{try{conn.close()}catch{}},50000)
  try{
    const caps=await imapCmd(conn,reader,'m2','CAPABILITY')
    const flags=caps.map(x=>x.line).join(' ')
    const list=await imapCmd(conn,reader,'m3','LIST "" "*"')
    const lines=list.map(x=>x.line).filter(x=>/^\* LIST /i.test(x))
    const selected=resolveFolderName(lines,folder)
    // Use the actual special-use mailbox, including Hostinger's INBOX prefix.
    if(!mailboxExists(lines,selected))await imapCmd(conn,reader,'m4',`CREATE ${quote(selected)}`)
    await imapCmd(conn,reader,'m5',`SELECT ${quote(selected)}`)
    const answer=await fn(conn,reader,selected,flags)
    try{await writeLine(conn,'m6 LOGOUT')}catch{}
    return answer
  }finally{
    clearTimeout(timer);try{conn.close()}catch{}
  }
}
function searchUids(parts:ImapPart[]){
  return parts.filter(p=>/^\* SEARCH(?: |$)/i.test(p.line)).flatMap(p=>p.line.replace(/^\* SEARCH\s*/i,'').split(/\s+/)).filter(x=>/^\d+$/.test(x))
}
async function byMessageId(c:Deno.Conn,r:Reader,id:string,tag='mf'){
  return searchUids(await imapCmd(c,r,tag,`UID SEARCH UNDELETED HEADER Message-ID ${quote(id)}`))
}
function imapInternalDate(date:string){
  const d=new Date(date)
  if(!Number.isFinite(+d))return ''
  const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]
  return ' "'+String(d.getUTCDate()).padStart(2,'0')+'-'+month+'-'+d.getUTCFullYear()+' '+d.toISOString().slice(11,19)+' +0000"'
}
async function appendMime(c:Deno.Conn,r:Reader,selected:string,message:string,flags:string,date='',tag='ma'){
  const bytes=encoder.encode(message)
  await writeLine(c,`${tag} APPEND ${quote(selected)} (${flags})${imapInternalDate(date)} {${bytes.length}}`)
  const continuation=await r.line()
  if(!continuation.startsWith('+'))throw new Error('IMAP APPEND was rejected')
  await writeAll(c,bytes)
  await writeAll(c,encoder.encode('\r\n'))
  while(true){
    const line=await r.line()
    if(!line.startsWith(tag+' '))continue
    if(!new RegExp('^'+tag+' OK(?:\\s|$)','i').test(line))throw new Error('IMAP APPEND failed')
    return
  }
}
function mimeMessageId(message:string){
  return message.match(/^Message-ID:\s*(<[^\r\n>]+>)/im)?.[1]||''
}
async function saveSentCopy(mailbox:string,message:string,date=''){
  const id=mimeMessageId(message)
  return withImapMirror(mailbox,'Sent',async(c,r,selected)=>{
    if(id&&(await byMessageId(c,r,id)).length)return
    await appendMime(c,r,selected,message,'\\Seen',date)
    if(id&&!(await byMessageId(c,r,id,'mf2')).length)throw new Error('IMAP accepted the copy but it could not yet be verified')
  })
}

async function sendMail(

  mailbox: string,

  toValue: string,

  ccValue: string,

  bccValue: string,

  subject: string,

  body: string,

  attachmentValue: unknown = [],
  htmlBody = '',
  tracking?: {messageId:string; branded?:boolean; autoReply?:boolean; inReplyTo?:string; beforeData:(mime:string)=>Promise<void>; accepted:()=>Promise<void>}

) {

  const to = parseRecipientList(toValue)

  const cc = parseRecipientList(ccValue)

  const bcc = parseRecipientList(bccValue)

  const recipients = uniqueEmails([...to, ...cc, ...bcc])



  if (!recipients.length) throw new MailFailure('invalid_recipient')



  const invalid = recipients.find(email => !validEmail(email))

  if (invalid) throw new MailFailure('invalid_recipient')



  const attachments = Array.isArray(attachmentValue)

    ? attachmentValue

        .map((item: any) => ({

          filename: safeFilename(item?.filename),

          mimeType:

            String(item?.mimeType || 'application/octet-stream')

              .replace(/[\r\n]/g, '')

              .trim() || 'application/octet-stream',

          size: Math.max(0, Number(item?.size || 0)),

          base64: String(item?.base64 || '').replace(/\s+/g, '')

        }))

        .filter(item => item.base64)

    : []



  const attachmentBytes = attachments.reduce(

    (sum, item) => sum + (item.size || Math.ceil(item.base64.length * 0.75)),

    0

  )



  if (attachmentBytes > 12 * 1024 * 1024) {

    throw new MailFailure('attachment_too_large')

  }



  const { user, password } = credentials(mailbox)

  const host = mailSetting(mailbox,'SMTP_HOST','smtp.hostinger.com')

  const port = Number(mailSetting(mailbox,'SMTP_PORT','465'))

  const conn = await connectMailTls(host,port)

  const reader = new Reader(conn)
  let smtpTimedOut=false
  const smtpTimer=setTimeout(()=>{smtpTimedOut=true;try{conn.close()}catch{}},75000)



  try {

    const greeting=await smtpRead(reader)
    if (greeting.code !== 220) {

      throw smtpProblem('greeting',greeting.code)

    }



    await smtpCmd(conn, reader, 'EHLO email.steadyhandsop.com', [250], 'greeting')

    await smtpCmd(conn, reader, 'AUTH LOGIN', [334], 'authenticate')

    await smtpCmd(conn, reader, btoa(user), [334], 'authenticate')

    await smtpCmd(conn, reader, btoa(password), [235], 'authenticate')

    await smtpCmd(conn, reader, `MAIL FROM:<${user}>`, [250], 'sender')



    for (const recipient of recipients) {

      await smtpCmd(conn, reader, `RCPT TO:<${recipient}>`, [250, 251], 'recipient')

    }



    await smtpCmd(conn, reader, 'DATA', [354], 'data')



    const headers = [

      `From: ${user}`,

      `To: ${to.join(', ') || 'undisclosed-recipients:;'}`

    ]



    if (cc.length) headers.push(`Cc: ${cc.join(', ')}`)



    headers.push(

      `Subject: ${tracking?.branded?subjectHeader(subject):cleanHeader(subject)}`,

      `Date: ${new Date().toUTCString()}`,

      'MIME-Version: 1.0'

    )
    if(tracking){
      headers.push('Message-ID: '+tracking.messageId)
      if(tracking.autoReply)headers.push('Auto-Submitted: auto-replied','X-Auto-Response-Suppress: All')
      if(tracking.inReplyTo&&/^<[^<>\r\n]+>$/.test(tracking.inReplyTo))headers.push('In-Reply-To: '+tracking.inReplyTo,'References: '+tracking.inReplyTo)
    }



    let message: string
    const cleanBody=String(body||'').replace(/\r?\n/g,'\r\n')
    const html=String(htmlBody||'').slice(0,100000)
    const altBoundary=`----=_SH_EMAIL_ALT_${crypto.randomUUID().replace(/-/g,'')}`
    const mimePart=(value:string)=>tracking?.branded?['Content-Transfer-Encoding: base64','',wrapBase64(b64Utf8(value))]:['Content-Transfer-Encoding: 8bit','',value]
    const altParts=html?[
      `--${altBoundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      ...mimePart(cleanBody),
      `--${altBoundary}`,
      'Content-Type: text/html; charset=UTF-8',
      ...mimePart(html.replace(/\r?\n/g,'\r\n')),
      `--${altBoundary}--`
    ]:[]
    // Only the trusted branded worker can add this fixed inline image; never load user-supplied CIDs.
    const includeReviewQR=Boolean(tracking?.branded&&html.includes('src="cid:steadyhands-google-review@steadyhandsop.com"'))
    const relatedBoundary=`----=_SH_EMAIL_RELATED_${crypto.randomUUID().replace(/-/g,'')}`
    const reviewQrBase64='iVBORw0KGgoAAAANSUhEUgAAAIQAAACECAYAAABRRIOnAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAhKADAAQAAAABAAAAhAAAAADOBoV4AAAMsUlEQVR4Ae2ci47bOBJFO4v8/y9nU549miP6iqTtDhaIKsCiivdFieZWNzqd+fH19fXr9/8++vPr1z8RP378OHLADuB3Yx4cXeLQuKIvLHngzSXMmfS7OvSuyZswe+iTbobhc/X7Gn+1/8+rhtb/3SdQ/5d+/N+bG7n7ur6RyWt+lpm86J0x06F/p3oP/Ku98Kx05KVKRuJWWNrXeYmfZdrbE2J2Ujfkfo7v7NsycrWe3T57Zzrn2gOevOjMgeGrat742ONd6ZMOD9xqX+vG51h5rV/lWFv9Ss972NcTwqfR/VdfiL4EpxN4+pJxYl9cpBHkCEZY0hlLOjBq5eIx5p690bF2tR6dMWvp4dEX/h0Y+VeV/dirdGBXnlfxnhCvnthfrv/WCbG6udzmlY4zTzpj7vFQ2avWMx36K51zrN3pv8Obnv2T3NVz94RYndDN+L4QN/vAV6/79CXjk3GUvB558FQ/XNIZo09e56QeDxmlAUt66+itd48/YcmLHo71n6jpmVb79IRYndDN+GNCfMeNdcbsdu7q/FmQl7y7mPPokxeu6nfsm/ZYYX6GsU9ea8wb3+l7Quyc0o00fSFu9GHvvOpPRuKO+B2N8xllu5j3S17zsx5v0vhZEg9mHXkJQ++adMasHXvr2HfU1Nq6xO9iPSF2T+omuuObyt33TbeU20mtrKTb3cM5eMijFo6OWpj5Wl/92dVd+UecZ3Cu+1Gf1mQkboV5L3LewXpCrE76ZnxfiJt94KvXPX6nciUcecZS4YwmY6Pea/SF4TGGFq7WKx4PdaVPPN60rzF0sww0Ve2deVY6+FmG99vV+Vl7Qvg0uv86JsQntw+vzzPdzpnOXPKSvatDX9Ue8LQHOnMJI8MVnTHnGB97vNYnbPS9sk55YM7pCeHT6L5/p7LvwPkEjp9DeFwhSSMFnTkwfFXNG7/qVxmJJ8t7zXQzjqyrurtH8ievMTzG0rOax5MqXusThheu1v0lg1Pp+jiBH79v0eU/9uXmWAL2XefnbDLZY8aVFh79Kxh7kVFr58C/Wp2HN+UmHXpXe/EYQwvHuupKB29vTwifYPf9JaPvwPkEjm8qz/B65TGDmhFU6xWPh2rvDEu5xshZYbt77Oaho5JfNT2LefrkhXN1nnH6lJM8YNb3lwxOsevjBJ5+UpnOxTco8WDcuFrjMYYOrtbwxtC5ojNGn7wzPb6qK++Kd9bYz7zmeFZjZMHVGn6F4U2VjOKcg7YnBCfR9XECfSH6IpxO4PimklGSxogdicebdDOu9PDOBXMemHXmZ/0n3lf3Y696nl0vnqSHc54x3jthzkt8wnpCcKJdHydw/KQy3RZumLkZ5jO1x/jYz/JWGck75l+t8ZpnP3MJwwNXa3sSD5Z0cLvV++JJudbBG0venhCcStfHCfSF6ItwOoHjm8oT+r8F44VxY40xdFc8eNLBrfLQ7dZVHs9iHT3c1V7w6K904NYl7wwjwzXlmScvYfbCW98TglPp+jiBn9wObg7rYsHSWVkHP9OjqWodOcbQGpvp0K9qykse6+DZn/VOTTnJl3QJe9XrZyYvYc7tCeHT6L7/+rvvwPkEjn/97VFyluQVIyiz//4E8ooHTzkJQ+/KMyc9XNIb2+3THitveoaUk3RkWz/ToXdN3hXWXzJ8gt3P/6EOt2n3ZqK/OldyrJthzsGDPnHGdnvnzfZwHjpj9Lt5s4zKcg7ZqZKz0u/qekKkU74x1hfixh9+evXjm0pIRkutGUMrDC961mN1zsjZm3Tw5sCclTDz7/Zp313Me+J55zmTdzdnpiO3nrMnhD+t7r+e/i7DN8k3h7MCs27kag2P/grDmyoZiVthaV97zBsfe3TpWYwlXcLwwI37sU66hI161mNlPzJGnnVPCE6i6+ME+kL0RTidwPTX8BkvjJtyzjAn22PcGcZneut2e57zSj/bz150xlImusQZI8d6MOvgE2dd6vGaI2fGlb4nhE+t+/lPKj85H24iN9NZcMasg0/Ylcf4/7Pn2f0Mq/dAu9KZx7Nb03Mlb0+IdCo3xvpC3PjDT6/+9JNKixgzHlVg1tFbB2Z94tGlmrzG8CQMrmrad+ZJeuft9p/k7Hp33yPl4TXXE2L3072J7vidSt6XW8P6qvpWJQ/8jHO2dckLD2eve3j05lKPvriZJ3H2puzkQWcvOiqasdoz42Y55sgz1hNiPNmbr/tC3PwCjK//9Jdbo+Bq7TGTNPCMJWvgCoOnWvdJv5vnZ/lkP3LSvnCVn/iE8Sz20ic9HL6rmrzW9oTwaXT//JPKdCarW5U8CeMWpzy45Fthu3lJt8pOz0VO4pyHztjKY+3Yp7xR887az9QT4p0T/Is9fSH+4g/3nVeb/qQyBXq8jLxHGjpj6OFqDU8tzHyt64/5f5CsS96Z3rnJCz/jyK+adOZT3i7mnFd7nou9yp+wnhCvnuxfrp/+J4V2352blvS+kYkHm2WUhhzrEkZequiLcw5a82DoEofmqs68cFfe2X7Jaz28sbRP0vWESCd1Y6wvxI0//PTqx08q0/hIBjD0rHfqrodRZz09nPczNtPB2Zv6XZ29ePws7q2t3hxeaxKGh1r6pHPO2FtPjrGeEOOJ3Xx9TIh0DtwcbpI1CUNfOnhj9o89+sLxGBv11pnDQ0birrzWjr3z2GPUjLkzXfKuMJ4h5cI5wxgeqp/VWE8In2D3/Wv4fQfOJ/D0G1OmGSVp9BjDg571VV3pEs9+5ujhrvab4WSUhhxjeOFYW1998lj7bp9y/SzwxtgLjvVY4e3tLxnjKd18ffykknPg1tTaNyfxYFTrnQNPTTpj6FKd5SZ9YWQnL9yVN+HkJC+cfdYlHq11YK673pnOeWm/nhA+oe77m8q+A+cTOL6pZHxQz7LnlXVpRJnHjY5aOLoVRoZr8pofe/SFe79RZ86eUee1PcbHfjcPn3PxGks6sFTJKI4cY/0lI53ajbHpN5W75+IbhifdPjA0V5W8pIez17rEo7UOLFVn4DGWPGDoa40nYehdVzp4cu1d9TMvXGX0hFid5M34vhA3+8BXr3v8J4VmwtWIYuS8o8M723/Fed+UZ54sdDOutPDo8ZszttLBk1veGeZs+ne8eNiLrLH2hBhP5Obr45tKbg43qc4lYZwXXK3tSTwYdaVf8bs56GY17WW939N49faiW2FkoGe9U529o/ceu96eEDsneyNNX4gbfdg7r3p8U5lGikcOYbu6mR7OdbVX4vGnZ4Krmrx4zCXMOfSv6vBV9X7g5LG+0pmn/8RLhmtPCJ9G9//+62/OYnXj4H3Twcioat549dbPdPbh2dXbS08G67GSnXRw9uzqdj3O293P2fR4nQe3qj0hVid0M74vxM0+8NXrTn8Nn9GTQlbjaMWTiS7tBVdaeGNkwNV6xeNJdeY15/1SDpg9YHhnHNqxJm/C8MHVmv1WWE8ITq/r4wSmEyKdkW9Y4l/FuLn2gaW9jKGzlz7pjKF7p6Z9U3bC0n67eTOv9yLPWPImrCdEOpUbY30hbvzhp1c//pNCjBdqiRk9ybjCyEkZcM6wbsbPuMqDT3krjOchg/VVTTrvceUr/Lu8r+6X9MZ6Qsw+tRtyx19/p3fnFvsGoYNjXTXpzONJOjjr3ScPvL3oVhjedyp72Ov9jF/1zsBrDB9creGNoVvV5AWztyeET6P7/iXbvgPnE5j+HCKNFOyJ8yiD38XIrYrXGDmJs45+pZvx7FVZ6Iy5Z79U8ZrDS02csVWf9sCT9oC7qv0l4+pkboof/5Tvk/fnllIrK91OMOvSvujM4UmcdYnHax299TMdeteV3tn48Mw4tK9U57GH/eaNj31PiPFEbr7uC3HzCzC+/vFNZRozo9jrNIKMpTzzZCUMLmUYw5swMqqiM0ZvL5hr8iZP0pGT9AlzBnzCyHVFbyz1K11PiHRqN8aefuvaNzKdCzfMOrCkN2aP8bHfzRt9Xnsv8oxZu9OTYa3z4L8L8z7f2fOclelnZY+eEJxE18cJ9IXoi3A6geObyhP6hxdpbCUsPYZ1iU9jEMzehM3y0CeNMe8BboycFYYXfa3tSTwY1XrnwFOt6wnBqXR9nMAfnxCzm1lPwO1MOjh/Vitd8ti/03sP8oztZJQGDxmF0cMVNvuDvjTJY54cdNTCky5hPSE4xa6PE+gL0RfhdAJPP4c4sZPFahwlqz2JB0ujLHlnOnMz74zjea6qvey3wshCz/qqpjxrzRvf6XkGZ/SE2Dm5G2mOCfHJO3PTnOFbZ7z6pB81tZ5lFD/LWXnLX39mGcWnHDzmwMrDH/gZV9rEk+FKnrHknenMJW9PCJ9u9/07lX0HzifwX7LbqVEvAeEPAAAAAElFTkSuQmCC'
    const alternativeType=`multipart/alternative; boundary="${altBoundary}"`
    const bodyType=includeReviewQR?`multipart/related; boundary="${relatedBoundary}"; type="multipart/alternative"`:alternativeType
    const htmlParts=includeReviewQR?[
      `--${relatedBoundary}`,`Content-Type: ${alternativeType}`,'',...altParts,
      `--${relatedBoundary}`,'Content-Type: image/png; name="google-review-qr.png"',
      'Content-ID: <steadyhands-google-review@steadyhandsop.com>','Content-Disposition: inline; filename="google-review-qr.png"',
      'Content-Transfer-Encoding: base64','',wrapBase64(reviewQrBase64),`--${relatedBoundary}--`
    ]:altParts
    if(attachments.length){
      const boundary=`----=_SH_EMAIL_${crypto.randomUUID().replace(/-/g,'')}`
      headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`)
      const parts=html?[
        `--${boundary}`,`Content-Type: ${bodyType}`,'',...htmlParts
      ]:[
        `--${boundary}`,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 8bit','',cleanBody
      ]
      for(const attachment of attachments){
        parts.push(`--${boundary}`,`Content-Type: ${attachment.mimeType}; name="${attachment.filename}"`,
          `Content-Disposition: attachment; filename="${attachment.filename}"`,'Content-Transfer-Encoding: base64','',wrapBase64(attachment.base64))
      }
      parts.push(`--${boundary}--`)
      message=headers.join('\r\n')+'\r\n\r\n'+parts.join('\r\n')
    }else if(html){
      headers.push(`Content-Type: ${bodyType}`)
      message=headers.join('\r\n')+'\r\n\r\n'+htmlParts.join('\r\n')
    }else{
      headers.push('Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 8bit')
      message=headers.join('\r\n')+'\r\n\r\n'+cleanBody
    }
    // Persist the transmitting state BEFORE any message bytes leave this function.
    if(tracking)await tracking.beforeData(message)
    await writeAll(conn,encoder.encode(message.replace(/^\./gm,'..')+'\r\n.\r\n'))
    const response=await smtpRead(reader)
    if(response.code!==250){
      if(response.code>=400&&response.code<600)throw new SmtpRejected(response.code)
      throw new Error('SMTP did not confirm acceptance.')
    }
    // The server has accepted responsibility for the message. Never resend because
    // QUIT or the subsequent IMAP copy failed.
    if(tracking)await tracking.accepted()
    try{await writeLine(conn,'QUIT')}catch{}
    clearTimeout(smtpTimer)
    try{conn.close()}catch{}

    // Do not retry SMTP if the copy fails: the message was already delivered.
    let sentSaved = false
    try {
      await saveSentCopy(mailbox, message)
      sentSaved = true
    } catch (error) {
      logMailProblem(tracking?.messageId?.split('@')[0].replace('<','')||crypto.randomUUID(),'sent_copy',error,mailbox)
    }
    return { ok: true, attachments: attachments.length, sentSaved }

  } catch(error){
    if(smtpTimedOut)throw new MailFailure('mail_timeout',null,'smtp_session')
    throw error
  } finally {
    clearTimeout(smtpTimer)

    try {

      conn.close()

    } catch {}

  }

}



type ImapPart = {

  line: string

  literal?: Uint8Array

}



async function imapCmd(

  conn: Deno.Conn,

  reader: Reader,

  tag: string,

  command: string

) {

  await writeLine(conn, `${tag} ${command}`)

  const parts: ImapPart[] = []



  while (true) {

    const line = await reader.line()

    const part: ImapPart = { line }

    const literal = line.match(/\{(\d+)\}$/)



    if (literal) part.literal = await reader.bytes(Number(literal[1]))

    parts.push(part)



    if (line.startsWith(tag + ' ')) {

      if (!new RegExp(`^${tag} OK`, 'i').test(line)) {

        throw new Error(`IMAP error: ${line}`)

      }

      return parts

    }

  }

}



function listMailboxName(line: string) {

  const quoted = line.match(/"((?:\\.|[^"])*)"\s*$/)

  if (quoted?.[1]) {

    return quoted[1].replace(/\\(["\\])/g, '$1').trim()

  }



  return line.match(/([^\s]+)\s*$/)?.[1]?.trim() || ''

}



function mailboxExists(lines: string[], name: string) {

  const wanted = name.toLowerCase()

  return lines.some(line => listMailboxName(line).toLowerCase() === wanted)

}



function resolveFolderName(lines: string[], folder: string) {

  if (!folder || folder.toLowerCase() === 'inbox') return 'INBOX'



  const specialFlags: Record<string, string[]> = {

    Sent: ['\\Sent'],

    Drafts: ['\\Drafts'],

    Trash: ['\\Trash'],

    Archive: ['\\Archive', '\\All'],

    Junk: ['\\Junk', '\\Spam']

  }



  const aliases: Record<string, string[]> = {

    Sent: ['sent', 'sent items', 'sent messages'],

    Drafts: ['draft', 'drafts'],

    Trash: ['trash', 'deleted', 'deleted items'],

    Archive: ['archive', 'archives', 'all mail'],

    Junk: ['junk', 'spam', 'junk email']

  }



  for (const flag of specialFlags[folder] || []) {

    const match = lines.find(line =>

      (line.match(/^\* LIST \(([^)]*)\)/i)?.[1]||'').toLowerCase().split(/\s+/).includes(flag.toLowerCase())

    )

    const name = match ? listMailboxName(match) : ''

    if (name) return name

  }



  const names = aliases[folder] || [folder.toLowerCase()]



  for (const line of [...lines].sort((a,b)=>Number(/^inbox[./]/i.test(listMailboxName(b)))-Number(/^inbox[./]/i.test(listMailboxName(a))))) {

    const name = listMailboxName(line)

    if (!name) continue



    const lower = name.toLowerCase()

    const base = lower.split(/[./]/).filter(Boolean).pop() || lower



    if (names.includes(lower) || names.includes(base)) return name

  }



  return `INBOX.${folder}`

}



async function openImap(mailbox: string, folder = 'Inbox') {
  const {conn,reader}=await loginImap(mailbox)
  try {
    let lines: string[] = []

    let selected = 'INBOX'



    // Inbox is standardized by IMAP, so skip LIST for the common path.
    if (folder && folder.toLowerCase() !== 'inbox') {

      const list = await imapCmd(conn, reader, 'a2', 'LIST "" "*"')

      lines = list.map(part => part.line).filter(line => line.startsWith('* LIST'))

      selected = resolveFolderName(lines, folder)



      if (

        (folder === 'Archive' || folder === 'Junk') &&

        !mailboxExists(lines, selected)

      ) {

        try {

          await imapCmd(conn, reader, 'a2c', `CREATE ${quote(selected)}`)

        } catch {}

      }

    }



    await imapCmd(conn, reader, 'a3', `SELECT ${quote(selected)}`)

    return { c: conn, r: reader, selected, listLines: lines }

  } catch (error) {

    try {

      conn.close()

    } catch {}

    throw error

  }

}


function parseHeaders(raw: string) {

  const lines = raw.replace(/\r\n/g, '\n').split('\n')

  const unfolded: string[] = []



  for (const line of lines) {

    if (/^[ \t]/.test(line) && unfolded.length) {

      unfolded[unfolded.length - 1] += ' ' + line.trim()

    } else {

      unfolded.push(line)

    }

  }



  const headers: Record<string, string> = {}



  for (const line of unfolded) {

    const i = line.indexOf(':')

    if (i > 0) {

      headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim()

    }

  }



  return headers

}



async function listMail(

  mailbox: string,

  folder = 'Inbox',

  options: {

    query?: string

    page?: number

    pageSize?: number

    sort?: 'newest' | 'oldest'

  } = {}

) {

  const sourceFolder = folder === 'Starred' ? 'Inbox' : folder

  const { c, r } = await openImap(mailbox, sourceFolder)



  try {

    const query = String(options.query || '').trim()

    const page = Math.max(0, Number(options.page || 0))

    const pageSize = Math.min(100, Math.max(10, Number(options.pageSize || 50)))

    const criteria: string[] = []



    if (folder === 'Starred') criteria.push('FLAGGED')

    if (query) criteria.push(`TEXT ${quote(query)}`)

    if (!criteria.length) criteria.push('ALL')



    const search = await imapCmd(c, r, 'a4', `UID SEARCH ${criteria.join(' ')}`)

    const searchLine =

      search.find(part => part.line.startsWith('* SEARCH'))?.line || '* SEARCH'



    let uids = searchLine

      .replace('* SEARCH', '')

      .trim()

      .split(/\s+/)

      .filter(Boolean)

      .sort((a, b) => Number(a) - Number(b))



    if (options.sort !== 'oldest') uids.reverse()



    const total = uids.length

    const start = page * pageSize

    const pageUids = uids.slice(start, start + pageSize)

    const messages: any[] = []



    if (pageUids.length) {

      // One batch fetch for all visible message headers.
      const parts = await imapCmd(

        c,

        r,

        'a5',

        `UID FETCH ${pageUids.join(',')} (UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES)])`

      )



      const byUid = new Map<string, any>()

      let currentUid = ''
      let currentFetchText = ''



      for (const part of parts) {

        const uidMatch = part.line.match(/\bUID\s+(\d+)/i)

        if (uidMatch?.[1]) {

          currentUid = uidMatch[1]

          currentFetchText = part.line

        } else if (currentUid) {

          currentFetchText += ' ' + part.line

        }



        if (!part.literal) continue



        const uid = uidMatch?.[1] || currentUid

        if (!uid) continue



        const headers = parseHeaders(new TextDecoder().decode(part.literal))
        // Decode RFC MIME encoded subjects and display names without fetching bodies.
        let decoded: any = null
        try { decoded = await PostalMime.parse(part.literal) } catch {}


        const responseText = currentFetchText || part.line



        byUid.set(uid, {

          id: uid,

          uid,

          sourceFolder,

          sender: decoded?.from?.name || decoded?.from?.address || headers.from || 'Unknown sender',

          from: decoded?.from?.address || headers.from || '',

          to: addressList(decoded?.to) || headers.to || '',

          cc: addressList(decoded?.cc) || headers.cc || '',
          messageId:headers['message-id']||'',
          inReplyTo:headers['in-reply-to']||'',
          references:headers.references||'',

          subject: decoded?.subject || headers.subject || '(No subject)',

          date: headers.date || '',

          time: headers.date || '',

          snippet: '',

          seen: /\\Seen/i.test(responseText),

          flagged: /\\Flagged/i.test(responseText),

          hasAttachments: /BODYSTRUCTURE[\s\S]*(ATTACHMENT|FILENAME|NAME)/i.test(responseText)

        })

      }



      for (const uid of pageUids) {

        const message = byUid.get(uid)

        if (message) messages.push(message)

      }

    }



    await imapCmd(c, r, 'z1', 'LOGOUT')



    return {

      messages,

      total,

      page,

      pageSize,

      hasMore: start + pageUids.length < total

    }

  } finally {

    try {

      c.close()

    } catch {}

  }

}


async function countUnread(mailbox: string) {

  const { c, r } = await openImap(mailbox, 'Inbox')



  try {

    const search = await imapCmd(c, r, 'u1', 'UID SEARCH UNSEEN')

    const line =

      search.find(part => part.line.startsWith('* SEARCH'))?.line || '* SEARCH'



    const count = line

      .replace('* SEARCH', '')

      .trim()

      .split(/\s+/)

      .filter(Boolean)

      .length



    await imapCmd(c, r, 'z1', 'LOGOUT')

    return { Inbox: count }

  } finally {

    try {

      c.close()

    } catch {}

  }

}



function bytesToBase64(bytes: Uint8Array) {

  let binary = ''



  for (let i = 0; i < bytes.length; i += 0x8000) {

    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))

  }



  return btoa(binary)

}



function fetchForUid(parts: ImapPart[], uid: string) {
  const groups: ImapPart[][]=[]
  let group: ImapPart[]=[]
  for(const part of parts){
    if(/^\* \d+ FETCH\b/i.test(part.line)){
      if(group.length)groups.push(group)
      group=[part]
    }else if(/^\* |^[A-Za-z][A-Za-z0-9]* (?:OK|NO|BAD)\b/i.test(part.line)){
      if(group.length)groups.push(group)
      group=[]
    }else if(group.length)group.push(part)
  }
  if(group.length)groups.push(group)
  for(const response of groups){
    const text=response.map(part=>part.line).join(' ')
    if(text.match(/\bUID\s+(\d+)/i)?.[1]!==uid)continue
    const literal=response.find(part=>part.literal)?.literal
    if(literal)return {literal,text}
  }
  throw new MailFailure('message_missing')
}

async function getMail(mailbox: string, uid: string, folder = 'Inbox') {
  if(!/^[1-9]\d{0,9}$/.test(uid)||Number(uid)>4294967295)throw new MailFailure('message_missing')
  const { c, r } = await openImap(mailbox, folder==='Starred'?'Inbox':folder)



  try {

    const parts = await imapCmd(c, r, 'a4', `UID FETCH ${uid} (UID FLAGS BODY.PEEK[])`)
    const {literal,text:flagText}=fetchForUid(parts,uid)
    const parsed = await PostalMime.parse(literal)



    await imapCmd(c, r, 'z1', 'LOGOUT')



    return {

      id: uid,

      uid,

      sender: parsed.from?.name || parsed.from?.address || 'Unknown sender',

      from: parsed.from?.address || '',

      replyTo: addressList(parsed.replyTo),

      to: addressList(parsed.to),

      cc: addressList(parsed.cc),

      subject: parsed.subject || '(No subject)',
      messageId: parsed.messageId || parsed.headers?.find((h:any)=>h.key==='message-id')?.value || '',
      inReplyTo: parsed.inReplyTo || '',
      references: parsed.references || '',

      date: parsed.date || '',

      seen: /\\Seen/i.test(flagText),

      flagged: /\\Flagged/i.test(flagText),

      html: typeof parsed.html === 'string' ? parsed.html : '',

      body: typeof parsed.text === 'string' ? parsed.text : '',

      attachments: (parsed.attachments || []).map((attachment: any, index: number) => {

        const content =

          attachment.content instanceof Uint8Array

            ? attachment.content

            : new Uint8Array(attachment.content || [])



        const mimeType =

          attachment.mimeType ||

          attachment.contentType ||

          'application/octet-stream'



        const base64 = bytesToBase64(content)



        return {

          filename: attachment.filename || 'Attachment',

          mimeType,

          contentId: attachment.contentId || attachment.cid || '',

          size: content.length,

          base64,

          dataUrl: `data:${mimeType};base64,${base64}`

        }

      })

    }

  } finally {

    try {

      c.close()

    } catch {}

  }

}



async function setFlag(

  mailbox: string,

  uid: string,

  folder: string,

  flag: string,

  enabled: boolean

) {

  const { c, r } = await openImap(mailbox, folder)



  try {

    await imapCmd(

      c,

      r,

      'f1',

      `UID STORE ${uid} ${enabled ? '+' : '-'}FLAGS.SILENT (${flag})`

    )

    await imapCmd(c, r, 'z1', 'LOGOUT')

    return { ok: true }

  } finally {

    try {

      c.close()

    } catch {}

  }

}



async function destinationFolder(

  c: Deno.Conn,

  r: Reader,

  listLines: string[],

  target: string

) {

  const destination = resolveFolderName(listLines, target)



  if (

    (target === 'Archive' || target === 'Junk') &&

    !mailboxExists(listLines, destination)

  ) {

    try {

      await imapCmd(c, r, 'cf1', `CREATE ${quote(destination)}`)

    } catch {}

  }



  return destination

}



async function moveMail(

  mailbox: string,

  uid: string,

  folder: string,

  target: 'Inbox' | 'Archive' | 'Junk' | 'Trash'

) {

  const { c, r, listLines } = await openImap(mailbox, folder)



  try {

    const destination =

      target === 'Inbox'

        ? 'INBOX'

        : await destinationFolder(c, r, listLines, target)



    try {

      await imapCmd(c, r, 'm1', `UID MOVE ${uid} ${quote(destination)}`)

    } catch {

      await imapCmd(c, r, 'm1', `UID COPY ${uid} ${quote(destination)}`)

      await imapCmd(c, r, 'm2', `UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`)

      await imapCmd(c, r, 'm3', 'EXPUNGE')

    }



    await imapCmd(c, r, 'z1', 'LOGOUT')

    return { ok: true }

  } finally {

    try {

      c.close()

    } catch {}

  }

}



async function deleteMail(mailbox: string, uid: string, folder = 'Inbox') {

  const { c, r, selected, listLines } = await openImap(mailbox, folder)



  try {

    const lower = selected.toLowerCase()

    const inTrash =

      folder === 'Trash' ||

      lower === 'trash' ||

      lower.endsWith('.trash') ||

      lower.endsWith('/trash')



    if (inTrash) {

      await imapCmd(c, r, 'd1', `UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`)

      await imapCmd(c, r, 'd2', 'EXPUNGE')

    } else {

      const trash = await destinationFolder(c, r, listLines, 'Trash')



      try {

        await imapCmd(c, r, 'd1', `UID MOVE ${uid} ${quote(trash)}`)

      } catch {

        await imapCmd(c, r, 'd1', `UID COPY ${uid} ${quote(trash)}`)

        await imapCmd(c, r, 'd2', `UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`)

        await imapCmd(c, r, 'd3', 'EXPUNGE')

      }

    }



    await imapCmd(c, r, 'z1', 'LOGOUT')

    return { ok: true }

  } finally {

    try {

      c.close()

    } catch {}

  }

}




type AdminClient = ReturnType<typeof createClient>

function cacheDate(value: unknown) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function cacheRowToMessage(row: any) {
  return {
    id: String(row.uid),
    uid: String(row.uid),
    mailbox_email: row.mailbox_email,
    sourceFolder: row.folder || 'Inbox',
    sender: row.sender || row.from_email || 'Unknown sender',
    from: row.from_email || '',
    to: row.to_email || '',
    cc: row.cc || '',
    messageId:row.message_id||'',hostingerSynced:!!row.hostinger_synced_at,
    subject: row.subject || '(No subject)',
    date: row.message_date || row.date_text || '',
    time: row.message_date || row.date_text || '',
    snippet: row.snippet || '',
    seen: row.seen === true,
    flagged: row.flagged === true,
    hasAttachments: row.has_attachments === true
  }
}

function safeFilterQuery(value: unknown) {
  return String(value || '')
    .trim()
    .replace(/[,%()]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 120)
}

async function cachedMailboxReady(admin: AdminClient, mailbox: string) {
  const { data, error } = await admin
    .from('sh_email_mail_cache')
    .select('uid')
    .eq('mailbox_email', mailbox)
    .eq('folder', 'Inbox')
    .limit(1)

  if (error) throw error
  return Array.isArray(data) && data.length > 0
}

async function ensureMailboxCacheSeeded(
  admin: AdminClient,
  mailbox: string,
  pageSize = 50
) {
  if (await cachedMailboxReady(admin, mailbox)) return

  const live = await listMail(mailbox, 'Inbox', {
    query: '',
    page: 0,
    pageSize: Math.min(100, Math.max(20, Number(pageSize || 50))),
    sort: 'newest'
  })

  await upsertHeaderCache(admin, mailbox, 'Inbox', live.messages || [])
}

async function listCachedMail(
  admin: AdminClient,
  mailbox: string,
  folder = 'Inbox',
  options: {
    query?: string
    page?: number
    pageSize?: number
    sort?: 'newest' | 'oldest'
  } = {}
) {
  const sourceFolder = folder === 'Starred' ? 'Inbox' : folder
  const page = Math.max(0, Number(options.page || 0))
  const pageSize = Math.min(100, Math.max(10, Number(options.pageSize || 50)))
  const start = page * pageSize
  const query = safeFilterQuery(options.query)

  let q = admin
    .from('sh_email_mail_cache')
    .select(
      'mailbox_email,folder,uid,sender,from_email,to_email,cc,subject,date_text,message_date,message_id,hostinger_synced_at,snippet,seen,flagged,has_attachments',
      { count: 'exact' }
    )
    .eq('mailbox_email', mailbox)
    .eq('folder', sourceFolder)

  if (folder === 'Starred') q = q.eq('flagged', true)

  if (query) {
    const p = `%${query}%`
    q = q.or(
      `sender.ilike.${p},from_email.ilike.${p},to_email.ilike.${p},cc.ilike.${p},subject.ilike.${p}`
    )
  }

  q = q
    .order('message_date', {
      ascending: options.sort === 'oldest',
      nullsFirst: options.sort === 'oldest'
    })
    .order('uid', { ascending: options.sort === 'oldest' })
    .range(start, start + pageSize - 1)

  const { data, error, count } = await q
  if (error) throw error

  const messages = (data || []).map(cacheRowToMessage)
  const total = Number(count || 0)

  return {
    messages,
    total,
    page,
    pageSize,
    hasMore: start + messages.length < total,
    cached: true
  }
}

async function listCachedAllInboxes(
  admin: AdminClient,
  mailboxes: string[],
  options: {
    query?: string
    page?: number
    pageSize?: number
    sort?: 'newest' | 'oldest'
  } = {}
) {
  const cleanMailboxes = [...new Set(mailboxes.map(normalizeMailbox).filter(Boolean))]
  const page = Math.max(0, Number(options.page || 0))
  const pageSize = Math.min(100, Math.max(10, Number(options.pageSize || 50)))
  const start = page * pageSize
  const query = safeFilterQuery(options.query)

  if (!cleanMailboxes.length) {
    return { messages: [], total: 0, page, pageSize, hasMore: false, cached: true }
  }

  let q = admin
    .from('sh_email_mail_cache')
    .select(
      'mailbox_email,folder,uid,sender,from_email,to_email,cc,subject,date_text,message_date,message_id,snippet,seen,flagged,has_attachments',
      { count: 'exact' }
    )
    .in('mailbox_email', cleanMailboxes)
    .eq('folder', 'Inbox')

  if (query) {
    const p = `%${query}%`
    q = q.or(
      `sender.ilike.${p},from_email.ilike.${p},to_email.ilike.${p},cc.ilike.${p},subject.ilike.${p}`
    )
  }

  q = q
    .order('message_date', {
      ascending: options.sort === 'oldest',
      nullsFirst: options.sort === 'oldest'
    })
    .order('uid', { ascending: options.sort === 'oldest' })
    .range(start, start + pageSize - 1)

  const { data, error, count } = await q
  if (error) throw error

  const messages = (data || []).map(cacheRowToMessage)
  const total = Number(count || 0)

  return {
    messages,
    total,
    page,
    pageSize,
    hasMore: start + messages.length < total,
    cached: true
  }
}

async function cachedUnreadCount(admin: AdminClient, mailbox: string) {
  const { data, error } = await admin
    .from('sh_email_push_mail_state')
    .select('unread_count')
    .eq('mailbox_email', mailbox)
    .maybeSingle()

  if (error) throw error
  if (!data) return null
  return { Inbox: Math.max(0, Number(data.unread_count || 0)), cached: true }
}

async function cachedAllUnreadCount(admin: AdminClient, mailboxes: string[]) {
  const cleanMailboxes = [...new Set(mailboxes.map(normalizeMailbox).filter(Boolean))]
  if (!cleanMailboxes.length) return { Inbox: 0, cached: true }

  const { data, error } = await admin
    .from('sh_email_push_mail_state')
    .select('mailbox_email,unread_count')
    .in('mailbox_email', cleanMailboxes)

  if (error) throw error
  return {
    Inbox: (data || []).reduce((sum, row) => sum + Math.max(0, Number(row.unread_count || 0)), 0),
    cached: true
  }
}

async function upsertHeaderCache(
  admin: AdminClient,
  mailbox: string,
  folder: string,
  messages: any[]
) {
  if (folder !== 'Inbox' || !messages.length) return

  const rows = messages.map(message => ({
    mailbox_email: mailbox,
    folder: 'Inbox',
    uid: Number(message.uid),
    sender: String(message.sender || message.from || 'Unknown sender'),
    from_email: String(message.from || ''),
    to_email: String(message.to || ''),
    cc: String(message.cc || ''),
    subject: String(message.subject || '(No subject)'),
    date_text: String(message.date || ''),
    message_date: cacheDate(message.date),
    message_id: String(message.messageId || '') || null,
    snippet: String(message.snippet || ''),
    seen: message.seen === true,
    flagged: message.flagged === true,
    has_attachments: message.hasAttachments === true,
    updated_at: new Date().toISOString()
  })).filter(row => Number.isFinite(row.uid))

  if (!rows.length) return

  const { error } = await admin
    .from('sh_email_mail_cache')
    .upsert(rows, { onConflict: 'mailbox_email,folder,uid' })

  if (error) console.error('Header cache upsert failed', error)
}

async function addKnownPreviews(admin:AdminClient, mailbox:string, folder:string, messages:any[]) {
  if (!messages.length) return
  try {
    const {data} = await admin.from('sh_email_mail_cache')
      .select('uid,message_id,snippet').eq('mailbox_email',mailbox).eq('folder',folder)
      .in('uid',messages.map(m=>Number(m.uid)).filter(Number.isFinite))
    const known = new Map((data||[]).map(row=>[String(row.uid),row]))
    for (const m of messages) {
      const saved = known.get(String(m.uid))
      if (m.messageId && saved?.message_id === m.messageId && saved.snippet) m.snippet = saved.snippet
    }
  } catch {}
}
async function rememberPreview(admin:AdminClient, mailbox:string, folder:string, uid:string, message:any) {
  const snippet = String(message.body||'').replace(/\s+/g,' ').trim().slice(0,180)
  if (!snippet || !message.messageId || Number(uid)<0) return
  try { await admin.from('sh_email_mail_cache').update({snippet})
    .eq('mailbox_email',mailbox).eq('folder',folder).eq('uid',Number(uid)).eq('message_id',message.messageId) } catch {}
}

async function getCachedBody(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string
) {
  const { data, error } = await admin
    .from('sh_email_message_body_cache')
    .select('payload')
    .eq('mailbox_email', mailbox)
    .eq('folder', folder)
    .eq('uid', Number(uid))
    .maybeSingle()

  if (error) throw error
  return data?.payload || null
}

async function saveCachedBody(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string,
  payload: any
) {
  const slim = {
    ...payload,
    attachments: (payload?.attachments || []).map((attachment: any, index: number) => ({
      index,
      filename: attachment.filename || 'Attachment',
      mimeType: attachment.mimeType || 'application/octet-stream',
      contentId: attachment.contentId || '',
      size: Number(attachment.size || 0)
    }))
  }

  const { error } = await admin
    .from('sh_email_message_body_cache')
    .upsert({
      mailbox_email: mailbox,
      folder,
      uid: Number(uid),
      payload: slim,
      updated_at: new Date().toISOString()
    }, { onConflict: 'mailbox_email,folder,uid' })

  if (error) console.error('Message body cache upsert failed', error)
  return slim
}

const canonicalMessageId = (value:unknown) => String(value||'').trim().replace(/^<|>$/g,'').trim()

// Use the stable Message-ID and reject ambiguous matches. Search only the same
// authorized mailbox and folder; never substitute a different email.
async function readIdentity(conn:Deno.Conn,reader:Reader,uid:string,tag:string){
  if(!/^[1-9]\d{0,9}$/.test(uid)||Number(uid)>4294967295)throw new MailFailure('message_missing')
  const parts=await imapCmd(conn,reader,tag,`UID FETCH ${uid} (UID FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])`)
  const {literal,text}=fetchForUid(parts,uid)
  return {messageId:parseHeaders(new TextDecoder().decode(literal))['message-id']||'',
    seen:/\\Seen/i.test(text),flagged:/\\Flagged/i.test(text)}
}
async function verifyCachedIdentity(mailbox:string,uid:string,folder:string){
  const {c,r}=await openImap(mailbox,folder)
  try{return await readIdentity(c,r,uid,'vr1')}finally{try{c.close()}catch{}}
}
async function findCurrentUid(mailbox:string,folder:string,expectedMessageId:string){
  const wanted=canonicalMessageId(expectedMessageId)
  // IMAP quoted search terms must be safe, bounded Message-IDs.
  if(!wanted||wanted.length>998||/[\r\n\0<>]/.test(wanted))throw new MailFailure('message_missing')
  const {c,r}=await openImap(mailbox,folder)
  try{
    const parts=await imapCmd(c,r,'rs1',`UID SEARCH HEADER Message-ID ${quote(wanted)}`)
    const candidates=[...new Set(parts.filter(p=>/^\* SEARCH(?:\s|$)/i.test(p.line)).flatMap(p=>p.line.replace(/^\* SEARCH\s*/i,'').trim().split(/\s+/)).filter(u=>/^[1-9]\d{0,9}$/.test(u)&&Number(u)<=4294967295))]
    if(!candidates.length||candidates.length>8)throw new MailFailure('message_missing')
    const matches:string[]=[]
    for(let i=0;i<candidates.length;i++){
      try{const identity=await readIdentity(c,r,candidates[i],'rs'+(i+2));if(canonicalMessageId(identity.messageId)===wanted)matches.push(candidates[i])}
      catch(error){if(classifyMailProblem(error).code!=='message_missing')throw error}
    }
    if(matches.length!==1)throw new MailFailure('message_missing')
    return matches[0]
  }finally{try{c.close()}catch{}}
}
async function getResolvedMail(mailbox:string,uid:string,folder:string,expectedMessageId:string){
  const expected=canonicalMessageId(expectedMessageId)
  try{
    const full=await getMail(mailbox,uid,folder)
    if(!expected||canonicalMessageId(full.messageId)===expected)return full
  }catch(error){if(classifyMailProblem(error).code!=='message_missing'||!expected)throw error}
  if(!expected)throw new MailFailure('message_missing')
  const resolved=await findCurrentUid(mailbox,folder,expected)
  const full=await getMail(mailbox,resolved,folder)
  if(canonicalMessageId(full.messageId)!==expected)throw new MailFailure('message_missing')
  return full
}

async function getMailCached(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder = 'Inbox',
  expectedMessageId = ''
) {
  folder=folder==='Starred'?'Inbox':folder
  const cached=await getCachedBody(admin,mailbox,uid,folder)
  if(Number(uid)<0){
    if(cached&&(!expectedMessageId||canonicalMessageId(cached.messageId)===canonicalMessageId(expectedMessageId)))return {...cached,uid,id:uid,cached:true,localOnly:true}
    throw new MailFailure('message_missing')
  }
  let expected=canonicalMessageId(expectedMessageId)
  if(!expected){
    const {data,error}=await admin.from('sh_email_mail_cache').select('message_id').eq('mailbox_email',mailbox).eq('folder',folder).eq('uid',Number(uid)).maybeSingle()
    if(error)throw error
    expected=canonicalMessageId(data?.message_id)
  }
  if(cached&&expected&&canonicalMessageId(cached.messageId)===expected){
    try{
      const identity=await verifyCachedIdentity(mailbox,uid,folder)
      if(canonicalMessageId(identity.messageId)===expected)return {...cached,uid,id:uid,seen:identity.seen,flagged:identity.flagged,cached:true,providerVerified:true}
    }catch(error){if(classifyMailProblem(error).code!=='message_missing')throw error}
    const resolved=await findCurrentUid(mailbox,folder,expected)
    const full=await getMail(mailbox,resolved,folder)
    if(canonicalMessageId(full.messageId)!==expected)throw new MailFailure('message_missing')
    const slim=await saveCachedBody(admin,mailbox,resolved,folder,full)
    return {...slim,cached:false,providerVerified:true}
  }
  const full=await getResolvedMail(mailbox,uid,folder,expected)
  const slim=await saveCachedBody(admin,mailbox,String(full.uid),folder,full)
  return {...slim,cached:false,providerVerified:true}
}

async function getMatchingSavedCopy(admin:AdminClient,mailbox:string,uid:string,folder:string,expectedMessageId:string){
  folder=folder==='Starred'?'Inbox':folder
  const saved=await getCachedBody(admin,mailbox,uid,folder)
  if(!saved)return null
  let expected=canonicalMessageId(expectedMessageId)
  if(!expected){
    const {data,error}=await admin.from('sh_email_mail_cache').select('message_id').eq('mailbox_email',mailbox).eq('folder',folder).eq('uid',Number(uid)).maybeSingle()
    if(error)return null
    expected=canonicalMessageId(data?.message_id)
  }
  return expected&&canonicalMessageId(saved.messageId)===expected?{...saved,uid,id:uid,cached:true,savedOnly:true}:null
}

async function getAttachment(
  mailbox: string,
  uid: string,
  folder: string,
  attachmentIndex: number,
  expectedMessageId = ''
) {
  const full = await getResolvedMail(mailbox, uid, folder, expectedMessageId)
  const index = Math.max(0, Number(attachmentIndex || 0))
  const attachment = full?.attachments?.[index]
  if (!attachment) throw new Error('Attachment not found.')

  return {
    index,
    filename: attachment.filename || 'Attachment',
    mimeType: attachment.mimeType || 'application/octet-stream',
    contentId: attachment.contentId || '',
    size: Number(attachment.size || 0),
    base64: attachment.base64 || '',
    dataUrl: attachment.dataUrl || ''
  }
}

async function updateCachedFlag(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string,
  flag: string,
  enabled: boolean
) {
  const normalizedFolder = folder === 'Starred' ? 'Inbox' : folder
  if (normalizedFolder !== 'Inbox') return

  const field = flag === '\\Seen' ? 'seen' : flag === '\\Flagged' ? 'flagged' : ''
  if (!field) return

  const { data: before } = await admin
    .from('sh_email_mail_cache')
    .select('seen,flagged')
    .eq('mailbox_email', mailbox)
    .eq('folder', 'Inbox')
    .eq('uid', Number(uid))
    .maybeSingle()

  await admin
    .from('sh_email_mail_cache')
    .update({ [field]: enabled, updated_at: new Date().toISOString() })
    .eq('mailbox_email', mailbox)
    .eq('folder', 'Inbox')
    .eq('uid', Number(uid))
  if (field === 'seen' && before && before.seen !== enabled) {
    const { data: state } = await admin
      .from('sh_email_push_mail_state')
      .select('unread_count')
      .eq('mailbox_email', mailbox)
      .maybeSingle()

    if (state) {
      const current = Math.max(0, Number(state.unread_count || 0))
      const next = Math.max(0, current + (enabled ? -1 : 1))
      await admin
        .from('sh_email_push_mail_state')
        .update({ unread_count: next, last_synced_at: new Date().toISOString() })
        .eq('mailbox_email', mailbox)
    }
  }

  const cachedBody = await getCachedBody(admin, mailbox, uid, normalizedFolder).catch(() => null)
  if (cachedBody) {
    cachedBody[field] = enabled
    await saveCachedBody(admin, mailbox, uid, normalizedFolder, cachedBody)
  }
}

async function setFlagCached(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string,
  flag: string,
  enabled: boolean
) {
  const result = await setFlag(mailbox, uid, folder, flag, enabled)
  await updateCachedFlag(admin, mailbox, uid, folder, flag, enabled).catch(error =>
    console.error('Cache flag update failed', error)
  )
  return result
}

async function removeCachedInboxMessage(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string
) {
  const normalizedFolder = folder === 'Starred' ? 'Inbox' : folder
  if (normalizedFolder !== 'Inbox') return

  await admin
    .from('sh_email_mail_cache')
    .delete()
    .eq('mailbox_email', mailbox)
    .eq('folder', 'Inbox')
    .eq('uid', Number(uid))

  await admin
    .from('sh_email_message_body_cache')
    .delete()
    .eq('mailbox_email', mailbox)
    .eq('folder', 'Inbox')
    .eq('uid', Number(uid))
}

async function moveMailCached(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string,
  target: 'Inbox' | 'Archive' | 'Junk' | 'Trash'
) {
  const result = await moveMail(mailbox, uid, folder, target)
  if (target !== 'Inbox') {
    await removeCachedInboxMessage(admin, mailbox, uid, folder).catch(error =>
      console.error('Cache move cleanup failed', error)
    )
  }
  return result
}

async function deleteMailCached(
  admin: AdminClient,
  mailbox: string,
  uid: string,
  folder: string
) {
  const result = await deleteMail(mailbox, uid, folder)
  await removeCachedInboxMessage(admin, mailbox, uid, folder).catch(error =>
    console.error('Cache delete cleanup failed', error)
  )
  return result
}


// Recover historical outgoing copies from messages already cached in other inboxes.
// This operation never sends SMTP mail. It is accessible to active administrators only.
// Keep a historical Sent record in Supabase, independent of IMAP's Sent folder.
async function cacheOutgoingSent(admin: AdminClient, mailbox: string, request: any, messageId?:string) {
  const date=new Date()
  const uid=-(Date.now()*1000+Math.floor(Math.random()*1000))
  const message={uid:String(uid),id:String(uid),sourceFolder:'Sent',mailbox_email:mailbox,
    from:mailbox,sender:mailbox,to:String(request.to||''),cc:String(request.cc||''),messageId,
    subject:String(request.subject||'(No subject)'),date:date.toISOString(),
    body:String(request.body||''),html:String(request.html||''),seen:true,flagged:false,
    attachments:(Array.isArray(request.attachments)?request.attachments:[]).map((a:any)=>({
      filename:String(a.filename||'Attachment'),mimeType:String(a.mimeType||'application/octet-stream'),
      size:Number(a.size||0)
    }))}
  const {error:headError}=await admin.from('sh_email_mail_cache').insert({
    mailbox_email:mailbox,folder:'Sent',uid,sender:mailbox,from_email:mailbox,
    to_email:message.to,cc:message.cc,subject:message.subject,date_text:message.date,
    message_date:message.date,message_id:messageId||null,snippet:message.body.slice(0,180),seen:true,flagged:false,
    has_attachments:message.attachments.length>0,updated_at:date.toISOString()
  })
  if(headError)throw headError
  const {error:bodyError}=await admin.from('sh_email_message_body_cache').insert({
    mailbox_email:mailbox,folder:'Sent',uid,payload:message,updated_at:date.toISOString()
  })
  if(bodyError)throw bodyError
  return uid
}

async function recoverHistoricalSent(admin: any) {
  const {data: active, error: mbError}=await admin.from('sh_email_mailboxes').select('email').eq('active',true)
  if(mbError)throw mbError
  const mailboxes=new Set((active||[]).map((row:any)=>normalizeMailbox(row.email)).filter(Boolean))
  const {data: cached, error: cacheError}=await admin.from('sh_email_message_body_cache')
    .select('mailbox_email,folder,uid,payload').eq('folder','Inbox').limit(1000)
  if(cacheError)throw cacheError
  const candidates=new Map<string,any>()
  for(const row of cached||[]){
    const item=row.payload||{}
    const from=normalizeMailbox(item.from)
    const date=new Date(item.date||'')
    if(!mailboxes.has(from)||!item.to||!item.subject||!Number.isFinite(date.getTime()))continue
    const body=String(item.body||'')
    const html=String(item.html||'')
    if(!body.trim()&&!html.trim())continue
    if(Array.isArray(item.attachments)&&item.attachments.length)continue
    const key=[from,String(item.to).toLowerCase().trim(),String(item.subject).trim(),date.toISOString()].join('|')
    if(!candidates.has(key))candidates.set(key,{from,to:String(item.to),cc:String(item.cc||''),subject:String(item.subject),date,body,html})
  }
  const result={candidates:candidates.size,recovered:0,alreadyPresent:0,failed:[] as string[]}
  const byMailbox=new Map<string,any[]>()
  for(const candidate of candidates.values()){
    if(!byMailbox.has(candidate.from))byMailbox.set(candidate.from,[])
    byMailbox.get(candidate.from)!.push(candidate)
  }
  for(const [mailbox,messages] of byMailbox){
    try{
      const sent=await listMail(mailbox,'Sent',{pageSize:100})
      const existing=new Set((sent.messages||[]).map((item:any)=>[
        String(item.to||'').toLowerCase().trim(),String(item.subject||'').trim(),
        new Date(item.date||'').toISOString?.()||''
      ].join('|')))
      for(const item of messages){
        const key=[item.to.toLowerCase().trim(),item.subject.trim(),item.date.toISOString()].join('|')
        if(existing.has(key)){result.alreadyPresent++;continue}
        const content=String(item.body||'').replace(/\r?\n/g,'\r\n')
        const subject=cleanHeader(item.subject)
        const headers=[`From: ${mailbox}`,`To: ${cleanHeader(item.to)}`,`Subject: ${subject}`,`Date: ${item.date.toUTCString()}`,
          'MIME-Version: 1.0','X-SH-Recovered-From-Cache: true']
        if(item.cc)headers.push(`Cc: ${cleanHeader(item.cc)}`)
        let mime=''
        if(item.html){
          const boundary='----=_SH_EMAIL_RECOVERY_'+crypto.randomUUID().replace(/-/g,'')
          headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`)
          mime=headers.join('\r\n')+'\r\n\r\n'+[`--${boundary}`,'Content-Type: text/plain; charset=UTF-8','',content,
            `--${boundary}`,'Content-Type: text/html; charset=UTF-8','',String(item.html).replace(/\r?\n/g,'\r\n'),`--${boundary}--`].join('\r\n')
        } else {
          headers.push('Content-Type: text/plain; charset=UTF-8')
          mime=headers.join('\r\n')+'\r\n\r\n'+content
        }
        try{await saveSentCopy(mailbox,mime);result.recovered++;existing.add(key)}
        catch(error){result.failed.push(mailbox+': '+String(error instanceof Error?error.message:error).slice(0,150))}
      }
    }catch(error){result.failed.push(mailbox+': '+String(error instanceof Error?error.message:error).slice(0,150))}
  }
  return result
}


class SmtpRejected extends MailFailure {
  constructor(status:number){const problem=smtpProblem('message',status);super(problem.code,status,'message')}
}
const SEND_TABLE='sh_email_email_send_attempts'
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sendColumns='attempt_id,draft_id,mailbox_email,status,message_id,created_at,updated_at,accepted_at,sent_cached,sent_saved,failure_code,failure_smtp_status'
function publicSendReceipt(row:any){
  if(!row)return {ok:false,status:'not_received'}
  let status=row.status
  if(['connecting','transmitting'].includes(status)&&Date.now()-Date.parse(row.updated_at)>150000)status='delivery_unknown'
  return {ok:status==='accepted',status,attemptId:row.attempt_id,messageId:row.message_id,acceptedAt:row.accepted_at,sentCached:row.sent_cached===true,sentSaved:row.sent_saved===true,errorCode:row.failure_code||null,smtpStatus:row.failure_smtp_status||null,errorRef:row.failure_code?row.attempt_id:null}
}
async function getSendReceipt(admin:AdminClient,userId:string,mailbox:string,attemptId:string,draftId?:string){
  const {data,error}=await admin.from(SEND_TABLE).select(sendColumns).eq('user_id',userId).eq('mailbox_email',mailbox).eq('attempt_id',attemptId).maybeSingle()
  if(error)throw error
  if(data||!draftId)return data
  const other=await admin.from(SEND_TABLE).select(sendColumns).eq('user_id',userId).eq('mailbox_email',mailbox).eq('draft_id',draftId).in('status',['connecting','transmitting','accepted','delivery_unknown']).limit(1).maybeSingle()
  if(other.error)throw other.error
  return other.data
}
async function trackedSend(admin:AdminClient,userId:string,mailbox:string,body:any){
  const attemptId=body.attempt_id||crypto.randomUUID()
  const draftId=body.draft_id||null
  if(!uuidPattern.test(attemptId)||(draftId&&!uuidPattern.test(draftId)))throw new Error('Invalid send receipt identifier.')
  // Preserve the exact outgoing fields before initiating SMTP; binary attachments
  // are already durably backed up by the new client draft mechanism.
  const payload={to:String(body.to||''),cc:String(body.cc||''),bcc:String(body.bcc||''),subject:String(body.subject||''),body:String(body.body||''),html:String(body.html||''),attachments:(Array.isArray(body.attachments)?body.attachments:[]).map((a:any)=>({filename:String(a.filename||''),mimeType:String(a.mimeType||''),size:Number(a.size||0)}))}
  const messageId='<'+attemptId+'@steadyhandsop.com>'
  const entry={attempt_id:attemptId,user_id:userId,mailbox_email:mailbox,draft_id:draftId,status:'connecting',payload,message_id:messageId}
  const {error:insertError}=await admin.from(SEND_TABLE).insert(entry)
  if(insertError){
    if(insertError.code!=='23505')throw new Error('Unable to safely record this send. SMTP was not started.')
    const existing=await getSendReceipt(admin,userId,mailbox,attemptId,draftId||undefined)
    if(!existing)throw new Error('Send identifier already in use. No message was sent by this request.')
    return publicSendReceipt(existing)
  }
  async function update(values:any){
    const {error}=await admin.from(SEND_TABLE).update({...values,updated_at:new Date().toISOString()}).eq('attempt_id',attemptId).eq('user_id',userId)
    if(error)throw error
  }
  let phase='connecting',sentCached=false,sentSaved=false,acceptedAt:string|null=null
  let failure:MailFailure|null=null
  const result=()=>({ok:phase==='accepted',status:phase,attemptId,messageId,acceptedAt,sentCached,sentSaved,errorCode:failure?.code||null,smtpStatus:failure?.smtpStatus||null,errorRef:failure?attemptId:null})
  try{
    const sent=await sendMail(mailbox,payload.to,payload.cc,payload.bcc,payload.subject,payload.body,Array.isArray(body.attachments)?body.attachments:[],payload.html,{
      messageId,branded:body.branded===true,autoReply:body.auto_reply===true,inReplyTo:String(body.in_reply_to||''),
      beforeData:async(mime)=>{await update({status:'transmitting',raw_mime:mime});phase='transmitting'},
      accepted:async()=>{
        phase='accepted';acceptedAt=new Date().toISOString()
        try{await update({status:'accepted',accepted_at:acceptedAt})}catch{console.error('SMTP accepted; receipt update failed',attemptId)}
        try{await cacheOutgoingSent(admin,mailbox,body,messageId);sentCached=true;await update({sent_cached:true,status:'accepted',accepted_at:acceptedAt})}catch{console.error('SMTP accepted; SQL Sent copy incomplete',attemptId)}
      }
    })
    sentSaved=sent.sentSaved
    if(sentSaved)try{await admin.from('sh_email_mail_cache').update({hostinger_synced_at:new Date().toISOString()}).eq('mailbox_email',mailbox).eq('folder','Sent').eq('message_id',messageId)}catch{}
    try{await update({status:'accepted',accepted_at:acceptedAt,sent_cached:sentCached,sent_saved:sentSaved})}catch{console.error('SMTP accepted; final receipt update failed',attemptId)}
    return result()
  }catch(error){
    if(phase!=='accepted'){
      phase=error instanceof SmtpRejected?'rejected':phase==='transmitting'?'delivery_unknown':'failed_before_data'
      failure=logMailProblem(attemptId,'send:'+phase,error,mailbox)
      try{await update({status:phase,failure_code:failure.code,failure_smtp_status:failure.smtpStatus})}catch{console.error('Send receipt update failed',attemptId)}
      await recordSupportTicket(admin,attemptId,'send',failure,userId,mailbox)
    }
    // If SMTP already returned 250, never report an SMTP failure.
    return result()
  }
}


const MIRRORS='sh_email_imap_draft_sync'
function b64Utf8(text:string){
  const bytes=encoder.encode(text)
  let binary=''
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(binary)
}
function subjectHeader(subject:string){
  const cleaned=cleanHeader(subject)
  return /[^\x20-\x7e]/.test(cleaned)?'=?UTF-8?B?'+b64Utf8(cleaned)+'?=':cleaned
}
function copyMime(mailbox:string,payload:any,id:string,date:string,attachments:any[]=[],draft=false,extraHeaders:string[]=[]){
  const headers=[`From: ${mailbox}`,`To: ${cleanHeader(payload.to||'')}`,`Subject: ${subjectHeader(String(payload.subject||''))}`,`Date: ${new Date(date).toUTCString()}`,`Message-ID: ${id}`,'MIME-Version: 1.0',...extraHeaders]
  if(payload.cc)headers.push('Cc: '+cleanHeader(payload.cc))
  if(draft&&payload.bcc)headers.push('Bcc: '+cleanHeader(payload.bcc))
  const textPart=['Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',wrapBase64(b64Utf8(String(payload.body||'')))]
  const boundary='SH_EMAIL_'+id.replace(/[^a-z0-9_-]/gi,'')+'_mixed'
  const alternative='SH_EMAIL_'+id.replace(/[^a-z0-9_-]/gi,'')+'_alt'
  const html=String(payload.html||'')
  let contentParts=textPart
  if(html){
    contentParts=[`Content-Type: multipart/alternative; boundary="${alternative}"`,'',`--${alternative}`,...textPart,`--${alternative}`,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',wrapBase64(b64Utf8(html)),`--${alternative}--`]
  }
  if(!attachments.length)return [...headers,...contentParts].join('\r\n')+'\r\n'
  const parts=[...headers,`Content-Type: multipart/mixed; boundary="${boundary}"`,'',`--${boundary}`,...contentParts]
  for(const a of attachments){
    const filename=safeFilename(a.filename)
    const mime=String(a.mimeType||'application/octet-stream').match(/^[\w.+-]+\/[\w.+-]+$/)?.[0]||'application/octet-stream'
    parts.push(`--${boundary}`,`Content-Type: ${mime}; name="${filename}"`,`Content-Disposition: attachment; filename="${filename}"`,'Content-Transfer-Encoding: base64','',wrapBase64(String(a.base64||'')))
  }
  parts.push(`--${boundary}--`)
  return parts.join('\r\n')+'\r\n'
}
async function loadDraftFiles(admin:AdminClient,row:any){
  const attachments=[]
  let bytes=0
  for(const a of row.payload.attachments||[]){
    if(!uuidPattern.test(a.id)||!Number.isInteger(a.parts)||a.parts<1||a.parts>80)throw new Error('Invalid attachment backup')
    const chunks=[]
    for(let i=0;i<a.parts;i+=4){
      const {data,error}=await admin.from('sh_email_email_draft_attachment_chunks').select('part,base64').eq('user_id',row.user_id).eq('attachment_id',a.id).gte('part',i).lt('part',i+4).order('part')
      if(error)throw error
      chunks.push(...(data||[]))
    }
    if(chunks.length!==a.parts||chunks.some((chunk:any,i:number)=>chunk.part!==i))throw new Error('Waiting for complete attachment backup')
    const base64=chunks.map((chunk:any)=>chunk.base64).join('')
    bytes+=Math.ceil(base64.length*0.75)
    if(bytes>12*1024*1024+100)throw new Error('Draft attachment size exceeds limit')
    attachments.push({...a,base64})
  }
  return attachments
}
async function fingerprint(bytes:Uint8Array){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
}
async function removeUnchangedMirror(c:Deno.Conn,r:Reader,oldId:string,oldHash:string,flags:string){
  if(!oldId||!oldHash)return
  const uids=await byMessageId(c,r,oldId,'md1')
  for(const uid of uids){
    const fetch=await imapCmd(c,r,'md2',`UID FETCH ${uid} (UID BODY.PEEK[])`)
    const literal=fetch.find(p=>p.literal)?.literal
    // Never remove a native draft which was edited in Hostinger.
    if(!literal||await fingerprint(literal)!==oldHash)continue
    await imapCmd(c,r,'md3',`UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`)
    if(/\bUIDPLUS\b/i.test(flags))await imapCmd(c,r,'md4',`UID EXPUNGE ${uid}`)
  }
}
async function syncDraftMirror(admin:AdminClient,userId:string,mailbox:string,draftId:string){
  if(!uuidPattern.test(draftId))throw new Error('Invalid draft identifier')
  const token=crypto.randomUUID()
  const claimed=await admin.rpc('sh_email_claim_imap_draft_sync',{p_user:userId,p_draft:draftId,p_mailbox:mailbox,p_token:token})
  if(claimed.error)throw claimed.error
  if(claimed.data!==true)return {status:'busy'}
  const key=(q:any)=>q.eq('user_id',userId).eq('draft_id',draftId).eq('mailbox_email',mailbox)
  try{
    const {data:row,error}=await admin.from('sh_email_email_drafts').select('version_id,draft_id,user_id,mailbox_email,status,saved_at,payload').eq('user_id',userId).eq('draft_id',draftId).maybeSingle()
    if(error)throw error
    if(!row||row.mailbox_email!==mailbox)return {status:'not_found'}
    const state=await key(admin.from(MIRRORS).select('synced_version,mirror_message_id,mirror_hash')).maybeSingle()
    if(state.error)throw state.error
    const old=state.data
    if(old?.synced_version===row.version_id)return {status:['sent','discarded'].includes(row.status)?'removed':'synced',versionId:row.version_id}
    let remove=['sent','discarded'].includes(row.status)
    if(!remove&&row.payload.send_attempt_id){
      const receipt=await getSendReceipt(admin,userId,mailbox,row.payload.send_attempt_id,draftId)
      remove=receipt?.status==='accepted'
    }
    if(!remove&&['queued','sending'].includes(row.status))return {status:'pending_send'}
    if(remove&&!old?.mirror_message_id){
      await key(admin.from(MIRRORS).update({synced_version:row.version_id,updated_at:new Date().toISOString()})).eq('lock_token',token)
      return {status:'removed',versionId:row.version_id}
    }
    const id=remove?'':'<sh-email-draft-'+row.version_id+'@steadyhandsop.com>'
    const mime=remove?'':copyMime(mailbox,row.payload,id,row.saved_at,await loadDraftFiles(admin,row),true,['X-SH-Draft-ID: '+draftId,'X-SH-Draft-Version: '+row.version_id])
    const hash=remove?'':await fingerprint(encoder.encode(mime))
    await withImapMirror(mailbox,'Drafts',async(c,r,selected,flags)=>{
      if(!remove){
        if(!(await byMessageId(c,r,id)).length)await appendMime(c,r,selected,mime,'\\Draft \\Seen',row.saved_at)
        if(!(await byMessageId(c,r,id,'mf2')).length)throw new Error('Hostinger draft not confirmed')
      }
      // The replacement has been confirmed first. Only remove the exact,
      // unchanged version previously created by this app; never purge the folder.
      if(old?.mirror_message_id&&old.mirror_message_id!==id)
        await removeUnchangedMirror(c,r,old.mirror_message_id,old.mirror_hash,flags)
    })
    const updated=await key(admin.from(MIRRORS).update({synced_version:row.version_id,mirror_message_id:id||null,mirror_hash:hash||null,updated_at:new Date().toISOString()})).eq('lock_token',token)
    if(updated.error)throw updated.error
    return {status:remove?'removed':'synced',versionId:row.version_id}
  }finally{
    await key(admin.from(MIRRORS).update({lock_token:null,lock_until:null})).eq('lock_token',token)
  }
}
function outgoingKey(item:any){
  const date=Date.parse(item.date||item.date_text||item.message_date||'')
  return [String(item.to||item.to_email||'').toLowerCase().trim(),String(item.subject||'(No subject)').trim(),Number.isFinite(date)?Math.floor(date/1000):''].join('|')
}
async function syncSentCopies(admin:AdminClient,userId:string,mailbox:string){
  // Save only existing Sent copies or SMTP-accepted receipts. No SMTP command
  // is called anywhere in this repair path.
  const token=crypto.randomUUID(),lockId='00000000-0000-0000-0000-000000000000'
  const claimed=await admin.rpc('sh_email_claim_imap_draft_sync',{p_user:userId,p_draft:lockId,p_mailbox:mailbox,p_token:token})
  if(claimed.error)throw claimed.error
  if(claimed.data!==true)return {status:'busy'}
  const answer={status:'done',synced:0,skipped:0,failed:0}
  try{
    const {data:receipts,error:receiptError}=await admin.from(SEND_TABLE).select('attempt_id,message_id,raw_mime,accepted_at').eq('mailbox_email',mailbox).eq('status','accepted').eq('sent_saved',false).not('raw_mime','is',null).limit(1)
    if(receiptError)throw receiptError
    const {data:cached,error:cacheError}=await admin.from('sh_email_mail_cache').select('uid,message_id,has_attachments,message_date,to_email,subject').eq('mailbox_email',mailbox).eq('folder','Sent').lt('uid',0).is('hostinger_synced_at',null).limit(2)
    if(cacheError)throw cacheError
    if(!receipts?.length&&!cached?.length)return answer
    for(const receipt of receipts||[]){
      try{
        await saveSentCopy(mailbox,receipt.raw_mime,receipt.accepted_at)
        await admin.from(SEND_TABLE).update({sent_saved:true,updated_at:new Date().toISOString()}).eq('attempt_id',receipt.attempt_id)
        await admin.from('sh_email_mail_cache').update({hostinger_synced_at:new Date().toISOString()}).eq('mailbox_email',mailbox).eq('folder','Sent').eq('message_id',receipt.message_id)
        answer.synced++
      }catch(error){if(isImapAuthRejected(error))throw error;answer.failed++}
    }
    let live:any[]=[]
    try{live=(await listMail(mailbox,'Sent',{pageSize:100})).messages||[]}catch(error){if(isImapAuthRejected(error))throw error}
    const already=new Set(live.map(outgoingKey))
    for(const row of cached||[]){
      if(receipts?.some(x=>x.message_id===row.message_id))continue
      try{
        const body=await getCachedBody(admin,mailbox,String(row.uid),'Sent')
        // Never create a partial Sent record or invent attachment content.
        if(row.has_attachments||!body||body.attachments?.length){answer.skipped++;continue}
        const date=body.date||row.message_date
        if(!Number.isFinite(Date.parse(date))){answer.skipped++;continue}
        const id=row.message_id||'<sh-email-recovered-'+String(Math.abs(Number(row.uid)))+'@steadyhandsop.com>'
        if(!already.has(outgoingKey(body))){
          const mime=copyMime(mailbox,body,id,date,[],false,['X-SH-Recovered-From-Cache: true'])
          await saveSentCopy(mailbox,mime,date)
          already.add(outgoingKey(body))
        }
        const updated=await admin.from('sh_email_mail_cache').update({hostinger_synced_at:new Date().toISOString(),message_id:id}).eq('mailbox_email',mailbox).eq('folder','Sent').eq('uid',row.uid)
        if(updated.error)throw updated.error
        answer.synced++
      }catch(error){if(isImapAuthRejected(error))throw error;answer.failed++}
    }
    return answer
  }finally{
    await admin.from(MIRRORS).update({lock_token:null,lock_until:null}).eq('user_id',userId).eq('draft_id',lockId).eq('mailbox_email',mailbox).eq('lock_token',token)
  }
}
async function listSyncedSent(admin:AdminClient,mailbox:string,options:any){
  let local=await listCachedMail(admin,mailbox,'Sent',options)
  try{
    const live=await listMail(mailbox,'Sent',options)
    const ids=new Set(live.messages.map((m:any)=>m.messageId).filter(Boolean))
    const keys=new Set(live.messages.map(outgoingKey))
    const extras=local.messages.filter((m:any)=>!m.hostingerSynced&&!(m.messageId&&ids.has(m.messageId))&&!keys.has(outgoingKey(m)))
    const messages=[...live.messages,...extras].sort((a:any,b:any)=>(options.sort==='oldest'?1:-1)*(Date.parse(a.date||'')-Date.parse(b.date||'')))
    return {...live,messages,total:live.total+extras.length,hasMore:live.hasMore||local.hasMore,cached:false}
  }catch{return local}
}

// Background worker, deliberately shares the original mailbox transport and receipt code.
function dbValue<T=any>(r:any):T{if(r.error)throw new Error('Email database operation failed');return r.data as T}
const activeTime=(r:any,now=Date.now())=>r.enabled&&(!r.starts_at||Date.parse(r.starts_at)<=now)&&(!r.ends_at||Date.parse(r.ends_at)>now)
function fillTemplate(value:string,vars:Record<string,unknown>){return value.replace(/\{\{\s*([\w]+)\s*\}\}/g,(m,k)=>Object.prototype.hasOwnProperty.call(vars,k)?String(vars[k]??''):m)}
function ruleMatches(r:any,m:any){
 if(!activeTime(r)||r.trigger_type!=='incoming')return false
 if(Date.parse(m.date||'')<Date.parse(r.enabled_at)-120000)return false
 if(r.sender_match&&!m.from.toLowerCase().includes(r.sender_match.toLowerCase()))return false
 if(r.subject_match&&!m.subject.toLowerCase().includes(r.subject_match.toLowerCase()))return false
 if(r.outside_hours){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:r.timezone,weekday:'short',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date())
  const hour=Number(parts.find(p=>p.type==='hour')?.value)
  if(!['Sat','Sun'].includes(parts.find(p=>p.type==='weekday')?.value||'')&&hour>=r.business_start&&hour<r.business_end)return false
 }
 return true
}
function automatedHeader(h:Record<string,string>){
 return (!!h['auto-submitted']&&!/^no$/i.test(h['auto-submitted'].trim()))||!!h['list-id']||!!h['list-unsubscribe']||/bulk|list|junk/i.test(h.precedence||'')||h['return-path']==='<>'||!!h['x-auto-response-suppress']
}
function simpleAddress(v:string){return /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(v)}
const isUnresolved=(...parts:unknown[])=>parts.some(x=>/\{\{|\}\}/.test(String(x||'')))
function safeButtonURL(value:string){
 try{
  const url=new URL(value)
  return /^https:\/\//i.test(value)&&!url.username&&!url.password&&!/[\s"<>\\]/.test(value)
 }catch{return false}
}
function escapeMail(value:string){return String(value||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')}
function renderMailBody(value:string,autoReply:boolean){
 // Escape untrusted contact and message content. Only parse the inline styles offered by the admin editor.
 const style=(s:string)=>escapeMail(s).replace(/\*\*([^*\n]{1,2048})\*\*/g,'<strong>$1</strong>').replace(/\*([^*\n]{1,2048})\*/g,'<em>$1</em>').replace(/\r?\n/g,'<br>\n')
 if(autoReply)return escapeMail(value).replace(/\r?\n/g,'<br>\n')
 const links=/\[([^\]\n]{1,200})\]\((https:\/\/[^\s)<>]{1,2048})\)/gi
 let html='',at=0
 for(const m of value.matchAll(links)){
  if(!safeButtonURL(m[2]))continue
  html+=style(value.slice(at,m.index))+'<a style="color:#155bad" href="'+escapeMail(m[2])+'">'+escapeMail(m[1])+'</a>'
  at=m.index!+m[0].length
 }
 return html+style(value.slice(at))
}
function brandedFooter(language:string){
 return language==='es'?'Steady Hands LLC\n¿Necesitas ayuda? support@steadyhandsop.com\nhttps://steadyhandsop.com':'Steady Hands LLC\nNeed help? Contact support@steadyhandsop.com\nhttps://steadyhandsop.com'
}
function renderMailFooter(value:string){
 return value.split(/(https:\/\/[^\s<>]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/g).map(part=>{
  if(safeButtonURL(part))return '<a href="'+escapeMail(part)+'" style="color:#155bad">'+escapeMail(part)+'</a>'
  if(simpleAddress(part))return '<a href="mailto:'+escapeMail(part)+'" style="color:#155bad">'+escapeMail(part)+'</a>'
  return renderMailBody(part,false)
 }).join('')
}
const googleReviewURL='https://g.page/r/CYNTfdjhAocZEBM/review'
const googleReviewCID='steadyhands-google-review@steadyhandsop.com'
function brandedMessage(j:any,unsubscribeToken?:string){
 if(!simpleAddress(j.recipient)||j.cc||j.bcc||!j.subject||!j.body||/[\r\n]/.test(j.subject))throw Error('Invalid private message')
 if(Boolean(j.button_label)!==Boolean(j.button_url)||j.button_url&&!safeButtonURL(j.button_url))throw Error('Invalid button URL')
 const es=j.language==='es'
 let body=String(j.body),footer='',button='',unsubscribe='',reviewCode=''
 const footerText=String(j.footer??brandedFooter(j.language))
 if(isUnresolved(j.subject,j.body,j.button_label,j.button_url,footerText))throw Error('Unresolved template variables')
 if(j.button_url){
  body+='\n\n'+j.button_label+' — '+j.button_url
  button='<p style="margin:30px 0 4px;text-align:center"><a style="display:inline-block;background:#1861c5;color:white;font-weight:bold;text-decoration:none;padding:13px 24px;border-radius:8px" href="'+escapeMail(j.button_url)+'">'+escapeMail(j.button_label)+'</a></p>'
 }
 if(j.button_url===googleReviewURL&&j.button_label){
  const caption=es?'Escanea para dejar una reseña':'Scan to leave a review'
  reviewCode='<div style="text-align:center;margin:18px 0"><a style="display:inline-block;background:#fff;padding:16px;border:1px solid #d8e3f0;border-radius:8px" href="'+googleReviewURL+'"><img alt="'+caption+'" src="cid:'+googleReviewCID+'" width="132" height="132" style="display:block;width:132px;height:132px"></a><p style="font:12px Arial,sans-serif;color:#49627c">'+caption+'</p></div>'
 }
 if(footerText)body+='\n\n'+footerText
 if(j.newsletter){
  if(!unsubscribeToken||!uuidPattern.test(unsubscribeToken))throw Error('Missing subscription')
  // Fragments never reach server request logs. Mail scanning GETs cannot unsubscribe recipients.
  const link='https://email.steadyhandsop.com/unsubscribe.html'+(es?'?lang=es':'')+'#'+unsubscribeToken
  const label=es?'Cancelar suscripción':'Unsubscribe'
  body+='\n\n'+label+' — '+link
  unsubscribe='<p style="margin:16px 0 0;text-align:center"><a href="'+link+'" style="display:inline-block;border:1px solid #b2c4da;padding:9px 15px;border-radius:6px;color:#355b87;text-decoration:none;font-weight:600">'+label+'</a></p>'
 }
 footer='<div style="border-top:1px solid #dce5ef;margin-top:28px;padding-top:18px;text-align:center;color:#49627c;font:12px/1.6 Arial,sans-serif">'+renderMailFooter(footerText)+unsubscribe+'</div>'
 const html='<!DOCTYPE html><html lang="'+(es?'es':'en')+'"><body style="margin:0;background:#f1f5fa;font:16px/1.6 Arial,sans-serif;color:#182d46;padding:24px 12px">'+
  '<div style="max-width:580px;margin:auto;background:#fff;border:1px solid #d8e3f0;border-radius:14px;overflow:hidden">'+
  '<div style="padding:24px;text-align:center;color:#102b4a;border-bottom:1px solid #d8e3f0"><img src="https://admin.steadyhandsop.com/assets/logo.png" width="44" alt="" style="display:inline-block;vertical-align:middle;margin-right:10px;width:44px;height:auto"><img src="https://admin.steadyhandsop.com/assets/wordmark.png" width="220" alt="Steady Hands Operations" style="display:inline-block;vertical-align:middle;width:220px;max-width:70%;height:auto"></div>'+
  '<div style="padding:30px"><h1 style="margin:0 0 22px;text-align:center;font:700 28px/1.15 Georgia,serif;color:#102b4a">'+escapeMail(j.subject)+'</h1>'+
  renderMailBody(j.body,!!j.auto_reply)+button+reviewCode+footer+'</div></div></body></html>'
 if(html.length>100000)throw Error('Rendered message exceeds the HTML limit')
 return {body,html}
}
async function activeTeamAdmin(db:AdminClient,userId:string){
 const role=dbValue(await db.from('team_permissions').select('role,active').eq('user_id',userId).maybeSingle())
 return role?.active===true&&role.role==='ADMIN'
}
async function addRuleJob(db:AdminClient,r:any,key:string,recipient:string,vars:any,extra:any={}){
 if(!simpleAddress(recipient))return false
 const template=dbValue(await db.from('sh_email_templates').select('subject,body,archived,language,category,button_label,button_url,footer,field_defaults').eq('id',r.template_id).maybeSingle())
 if(!template||template.archived||/^(authentication|marketing)$/i.test(template.category))return false
 const access=dbValue(await db.from('sh_email_mail_access').select('active,role').eq('user_id',r.created_by).maybeSingle())
 if(!access?.active||access.role!=='admin'||!await activeTeamAdmin(db,r.created_by))return false
 const mailbox=dbValue(await db.from('sh_email_mailboxes').select('active').eq('email',r.mailbox_email).maybeSingle())
 if(!mailbox?.active)return false
 const values={...template.field_defaults}
 for(const [k,v] of Object.entries(vars||{}))if(k==='emoji'||String(v??'').trim())values[k]=v
 for(const k of ['first_name','full_name','name','recipient_name','client_name','customer_name','contact_name'])if(!values[k]||String(values[k]).includes('@'))values[k]=(!String(values.full_name||'').includes('@')?(k==='first_name'?String(values.full_name||'').split(/\s+/)[0]:values.full_name):'')||(template.language==='es'?'amigo/a':'there')
 values.emoji=String(values.emoji??'').trim().toLowerCase()==='none'?'':String(values.emoji??'').trim().slice(0,64)
 values.greeting=values.greeting||(template.language==='es'?'Hola':'Hi')
 Object.assign(values,{email:recipient,recipient_email:recipient,mailbox_email:r.mailbox_email})
 const subject=fillTemplate(template.subject,values).replace(/[\r\n]+/g,' ').slice(0,500),body=fillTemplate(template.body,values)
 const button_label=fillTemplate(template.button_label||'',values),button_url=fillTemplate(template.button_url||'',values)
 // Unknown variables are never mailed as literal placeholders.
 const footer=template.footer==null?null:fillTemplate(template.footer,values)
 const missing=isUnresolved(subject,body,button_label,button_url,footer)||(button_url&&!safeButtonURL(button_url))
 const status=r.delivery_mode==='draft'?'draft':r.delivery_mode==='review'||missing?'review':'queued'
 const job={automation_id:r.id,template_id:r.template_id,branded:true,language:template.language,button_label,button_url,footer,owner_id:r.created_by,mailbox_email:r.mailbox_email,recipient,subject,body,status,
  due_at:new Date(Date.now()+r.delay_minutes*60000).toISOString(),dedupe_key:r.id+':'+key,
  error:missing?'Template contains unresolved variables. Review before sending.':null,...extra}
 const ins=await db.from('sh_email_jobs').upsert(job,{onConflict:'dedupe_key',ignoreDuplicates:true}).select('id')
 const rows=dbValue<any[]>(ins)
 if(rows.length)dbValue(await db.from('sh_email_automation_runs').upsert({automation_id:r.id,job_id:rows[0].id,event_key:key,outcome:status},{onConflict:'automation_id,event_key',ignoreDuplicates:true}))
 // A unique key means a previously processed event never creates a second send.
 return true
}
async function scanIncoming(db:AdminClient,box:string,rules:any[],company:string[]){
 const {conn,reader}=await loginImap(box)
 try{
  const selection=await imapCmd(conn,reader,'sh1','SELECT "INBOX"')
  const selected=selection.map(x=>x.line).join(' ')
  const validity=selected.match(/UIDVALIDITY\s+(\d+)/i)?.[1]
  if(!validity)throw Error('UIDVALIDITY unavailable; no replies generated')
  const state=dbValue(await db.from('sh_email_sync_state').select('*').eq('mailbox_email',box).maybeSingle())
  const search=await imapCmd(conn,reader,'sh2','UID SEARCH '+(state?.uidvalidity===validity?'UID '+(Number(state.last_uid)+1)+':*':'ALL'))
  const all=(search.find(p=>p.line.startsWith('* SEARCH'))?.line||'').replace('* SEARCH','').trim().split(/\s+/).filter(x=>/^\d+$/.test(x)).map(Number).sort((a,b)=>a-b)
  // First sync and UIDVALIDITY changes seed a baseline, never reply to historical mail.
  if(!state||state.uidvalidity!==validity){
   dbValue(await db.from('sh_email_sync_state').upsert({mailbox_email:box,uidvalidity:validity,last_uid:all.reduce((a,b)=>Math.max(a,b),0),checked_at:new Date().toISOString()}));return {baseline:true,processed:0}
  }
  let last=Number(state.last_uid),processed=0
  for(const uid of all.filter(n=>n>last).slice(0,20)){
   const parts=await imapCmd(conn,reader,'sh3','UID FETCH '+uid+' (BODY.PEEK[HEADER])')
   const literal=parts.find(p=>p.literal)?.literal
   if(literal){
    const h=parseHeaders(new TextDecoder().decode(literal))
    let parsed:any;try{parsed=await PostalMime.parse(literal)}catch{parsed={}}
    const from=String(parsed.from?.address||'').trim().toLowerCase(),replyTo=String(parsed.replyTo?.[0]?.address||from).toLowerCase()
    const subject=String(parsed.subject||h.subject||'(No subject)'),messageId=String(h['message-id']||'')
    const blocked=!simpleAddress(from)||!simpleAddress(replyTo)||company.includes(from)||company.includes(replyTo)||/no[.-]?reply|mailer-daemon|postmaster/i.test(from.split('@')[0])||automatedHeader(h)||!messageId
    if(!blocked){
     const candidates=rules.filter(r=>ruleMatches(r,{from,subject,date:h.date}))
     // First matching rule wins, avoiding multiple automatic replies to one message.
     for(const r of candidates){
      const seen=dbValue(await db.from('sh_email_jobs').select('id').eq('automation_id',r.id).eq('recipient',replyTo).gte('created_at',new Date(Date.now()-r.cooldown_hours*3600000).toISOString()).not('status','in','("cancelled","failed")').limit(1))
      if(seen.length)break
      if(await addRuleJob(db,r,'incoming:'+messageId,replyTo,{first_name:String(parsed.from?.name||'').trim().split(/\s+/)[0],full_name:String(parsed.from?.name||'').trim(),sender:from,original_subject:subject},{in_reply_to:messageId,auto_reply:true}))break
     }
    }
   }
   last=uid;processed++
   dbValue(await db.from('sh_email_sync_state').update({last_uid:last,checked_at:new Date().toISOString()}).eq('mailbox_email',box).eq('uidvalidity',validity))
  }
  if(!processed)dbValue(await db.from('sh_email_sync_state').update({checked_at:new Date().toISOString()}).eq('mailbox_email',box))
  return {processed}
 }finally{try{conn.close()}catch{}}
}
async function processJob(db:AdminClient){
 const expired=dbValue<any[]>(await db.from('sh_email_jobs').select('id').eq('status','sending').lt('lease_until',new Date().toISOString()).limit(20))
 for(const j of expired){
  const receipt=dbValue(await db.from(SEND_TABLE).select('status,message_id,failure_code').eq('attempt_id',j.id).maybeSingle())
  const status=receipt?.status==='accepted'?'sent':receipt&&['rejected','failed_before_data'].includes(receipt.status)?'failed':'uncertain'
  dbValue(await db.from('sh_email_jobs').update({status,lease_until:null,error:status==='uncertain'?'Delivery outcome unknown. Check the provider Sent folder before creating another message.':receipt?.failure_code||null,provider_id:receipt?.message_id||null,updated_at:new Date().toISOString()}).eq('id',j.id).eq('status','sending'))
 }
 const rows=dbValue<any[]>(await db.rpc('sh_email_claim_job'))
 if(!rows.length)return false
 const j=rows[0]
 let status='failed',error:string|null='Mailbox or permission no longer active',provider_id:string|null=null
 let started=false
 try{
  const access=dbValue(await db.from('sh_email_mail_access').select('active,role').eq('user_id',j.owner_id).maybeSingle())
  const box=dbValue(await db.from('sh_email_mailboxes').select('active').eq('email',j.mailbox_email).maybeSingle())
  const perm=access?.role==='admin'||!!dbValue(await db.from('sh_email_mailbox_permissions').select('id').eq('user_id',j.owner_id).eq('mailbox_email',j.mailbox_email).maybeSingle())
  const rule=j.automation_id?dbValue(await db.from('sh_email_automations').select('enabled').eq('id',j.automation_id).maybeSingle()):null
  if(j.automation_id&&!rule?.enabled){status='cancelled';error='Automation disabled before delivery'}
  else if(access?.active&&box?.active&&perm){
   if(isUnresolved(j.subject,j.body,j.button_label,j.button_url,j.footer)){status='failed';error='Unresolved template variables'}
   else{
    let content={body:j.body,html:j.html},deliver=true
    if(j.branded||j.newsletter){
     // Recheck admin privileges, bounces, directory exclusions and live opt-in at delivery time.
     const [policy]=dbValue<any[]>(await db.rpc('sh_email_recipient_policy',{p_emails:[String(j.recipient).trim().toLowerCase()]}))
     if(access.role!=='admin'||!await activeTeamAdmin(db,j.owner_id)){
      status='cancelled';error='Administrator access no longer active';deliver=false
     }else if(!policy||policy.blocked||j.newsletter&&!policy.subscribed){
      status='cancelled';error='Recipient suppressed or consent no longer active';deliver=false
     }else{
      try{content=brandedMessage(j,policy.unsubscribe_token)}
      catch{status='failed';error='Review the message length, recipient, subject and button link before sending again.';deliver=false}
     }
    }
    if(deliver){
     started=true
     const receipt=await trackedSend(db,j.owner_id,j.mailbox_email,{attempt_id:j.id,to:j.recipient,cc:j.cc,bcc:j.bcc,subject:j.subject,...content,attachments:j.attachments,auto_reply:j.auto_reply,in_reply_to:j.in_reply_to,branded:j.branded})
     status=receipt.status==='accepted'?'sent':['rejected','failed_before_data'].includes(receipt.status)?'failed':'uncertain'
     provider_id=receipt.messageId||null;error=status==='sent'?null:receipt.errorCode||'Provider did not confirm delivery. Check Sent before retrying.'
    }
   }
  }
 }catch(e){status=started?'uncertain':'failed';error=started?'Worker interrupted — verify provider Sent before resending.':'Could not verify delivery permissions. No message was sent.';console.error('SH worker delivery error',j.id)}
 dbValue(await db.from('sh_email_jobs').update({status,error,provider_id,lease_until:null,updated_at:new Date().toISOString()}).eq('id',j.id).eq('status','sending'))
 dbValue(await db.from('sh_email_delivery_logs').insert({job_id:j.id,status,detail:error}))
 return true
}
async function runMailWorker(db:AdminClient){
 const token=crypto.randomUUID(),locked=dbValue<boolean>(await db.rpc('sh_email_acquire_worker',{p_token:token}))
 if(!locked)return {busy:true}
 try{
  const rules=dbValue<any[]>(await db.from('sh_email_automations').select('*').eq('enabled',true)).filter(r=>activeTime(r))
  // Create jobs for explicit business events. Only trusted server integrations may insert these.
  const events=dbValue<any[]>(await db.from('sh_email_events').select('*').is('processed_at',null).order('created_at').limit(20))
  for(const e of events){
   for(const r of rules.filter(r=>['event','followup'].includes(r.trigger_type)&&r.event_type===e.event_type&&r.mailbox_email===e.mailbox_email&&Date.parse(e.created_at)>=Date.parse(r.enabled_at)))
    await addRuleJob(db,r,'event:'+e.id,e.recipient,e.variables)
   dbValue(await db.from('sh_email_events').update({processed_at:new Date().toISOString()}).eq('id',e.id))
  }
  for(const r of rules.filter(r=>['scheduled','recurring'].includes(r.trigger_type)&&r.next_run_at&&Date.parse(r.next_run_at)<=Date.now())){
   const due=r.next_run_at
   await addRuleJob(db,r,'schedule:'+due,r.recipient,{})
   const next=r.trigger_type==='recurring'?new Date(Math.max(Date.now(),Date.parse(due))+r.recurrence_minutes*60000).toISOString():null
   dbValue(await db.from('sh_email_automations').update({next_run_at:next}).eq('id',r.id).eq('next_run_at',due))
  }
  const company=dbValue<any[]>(await db.from('sh_email_mailboxes').select('email').eq('active',true)).map(x=>x.email)
  const processed=await processJob(db)
  const mailboxRules=rules.filter(r=>r.trigger_type==='incoming'&&company.includes(r.mailbox_email))
  const scanBoxes=[...new Set(mailboxRules.map(r=>r.mailbox_email))]
  let scan:any=null
  if(scanBoxes.length){
   const states=dbValue<any[]>(await db.from('sh_email_sync_state').select('mailbox_email,checked_at').in('mailbox_email',scanBoxes))
   const box=scanBoxes.sort((a,b)=>(Date.parse(states.find(s=>s.mailbox_email===a)?.checked_at||'')||0)-(Date.parse(states.find(s=>s.mailbox_email===b)?.checked_at||'')||0))[0]
   try{scan=await scanIncoming(db,box,mailboxRules.filter(r=>r.mailbox_email===box),company)}catch(e){console.error('SH worker scan failed',box);scan={error:'Mailbox sync failed'};await db.from('sh_email_sync_state').update({checked_at:new Date().toISOString()}).eq('mailbox_email',box)}
  }
  return {processed,scan}
 }finally{await db.from('sh_email_worker_lock').delete().eq('id',true).eq('token',token)}
}
async function verifyWorker(req:Request){
 const secret=Deno.env.get('SH_EMAIL_WORKER_SECRET')||'',ts=req.headers.get('x-sh-cron-timestamp')||'',signature=req.headers.get('x-sh-cron-signature')||''
 if(secret.length<32||!/^\d{10}$/.test(ts)||Math.abs(Date.now()/1000-Number(ts))>120||!/^[0-9a-f]{64}$/.test(signature))return false
 const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify'])
 return crypto.subtle.verify('HMAC',key,new Uint8Array(signature.match(/../g)!.map(x=>parseInt(x,16))),encoder.encode('sh-email-worker:'+ts))
}

Deno.serve(async req => {

  if (req.method === 'OPTIONS') {

    return new Response('ok', { headers: cors })

  }



  if(req.method!=='POST')return json({error:'Method not allowed'},405)
  if(req.headers.has('x-sh-cron-signature')){
    if(!await verifyWorker(req))return json({error:'Unauthorized worker'},401)
    try{const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);return json(await runMailWorker(db))}
    catch(e){console.error('SH email worker failed');return json({error:'Worker failed'},500)}
  }
  const errorRef=crypto.randomUUID()
  let action='mail_request',requestMailbox=''
  let supportAdmin:AdminClient|null=null,supportUser:string|null=null,supportMailbox=''
  try {

    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')

    if (!token) return json({ error: 'Not signed in.' }, 401)



    const admin = createClient(

      Deno.env.get('SUPABASE_URL')!,

      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    )



    const {

      data: { user },

      error: userError

    } = await admin.auth.getUser(token)



    if (userError || !user) {

      return json({ error: 'Not signed in.' }, 401)

    }



    const { data: accessRows, error: accessError } = await admin

      .from('sh_email_mail_access')

      .select('role,active,mailbox_email')

      .eq('user_id', user.id)



    if (accessError) throw accessError



    const activeRows = (accessRows || []).filter(row => row?.active === true)

    if (!activeRows.length) {

      return json({ error: 'No mailbox access.' }, 403)

    }



    supportAdmin=admin;supportUser=user.id

    const isAdmin = activeRows.some(

      row => String(row.role || '').toLowerCase() === 'admin'

    )



    const body = await req.json()
    action=String(body.action||'mail_request').replace(/[^a-z_]/g,'').slice(0,40)||'mail_request'
    requestMailbox=normalizeMailbox(body.mailbox_email)



    if (body.action === 'recover_sent') {
      if(!isAdmin)return json({error:'Administrator access required.'},403)
      return json({data:await recoverHistoricalSent(admin)})
    }

    if (body.action === 'mailboxes') {
      if (isAdmin) {
        const { data, error } = await admin
          .from('sh_email_mailboxes')
          .select('email')
          .eq('active', true)
          .order('email')

        if (error) throw error

        return json({
          data: (data || [])
            .map(row => normalizeMailbox(row.email))
            .filter(Boolean)
        })
      }

      const { data: permissions, error: permissionError } = await admin
        .from('sh_email_mailbox_permissions')
        .select('mailbox_email')
        .eq('user_id', user.id)

      if (permissionError) throw permissionError

      const requested = [
        ...new Set(
          (permissions || [])
            .map(row => normalizeMailbox(row.mailbox_email))
            .filter(Boolean)
        )
      ]

      if (!requested.length) {
        return json({ data: [] })
      }

      const { data: activeMailboxes, error: mailboxError } = await admin
        .from('sh_email_mailboxes')
        .select('email')
        .eq('active', true)
        .in('email', requested)
        .order('email')

      if (mailboxError) throw mailboxError

      return json({
        data: (activeMailboxes || [])
          .map(row => normalizeMailbox(row.email))
          .filter(Boolean)
      })
    }

    if (body.action === 'all_inboxes' || body.action === 'all_counts') {
      let allowedMailboxes: string[] = []

      if (isAdmin) {
        const { data, error } = await admin
          .from('sh_email_mailboxes')
          .select('email')
          .eq('active', true)
          .order('email')

        if (error) throw error
        allowedMailboxes = (data || [])
          .map(row => normalizeMailbox(row.email))
          .filter(Boolean)
      } else {
        const { data: permissions, error: permissionError } = await admin
          .from('sh_email_mailbox_permissions')
          .select('mailbox_email')
          .eq('user_id', user.id)

        if (permissionError) throw permissionError

        const requested = [...new Set(
          (permissions || [])
            .map(row => normalizeMailbox(row.mailbox_email))
            .filter(Boolean)
        )]

        if (requested.length) {
          const { data, error } = await admin
            .from('sh_email_mailboxes')
            .select('email')
            .eq('active', true)
            .in('email', requested)

          if (error) throw error
          allowedMailboxes = (data || [])
            .map(row => normalizeMailbox(row.email))
            .filter(Boolean)
        }
      }

      if (body.action === 'all_counts') {
        return json({ data: await cachedAllUnreadCount(admin, allowedMailboxes) })
      }

      // Repair an incomplete cache automatically. This matters when push-mail state
      // already existed before the header cache table was introduced.
      await Promise.allSettled(
        allowedMailboxes.map(mailbox =>
          ensureMailboxCacheSeeded(
            admin,
            mailbox,
            Number(body.page_size || 50)
          )
        )
      )

      return json({
        data: await listCachedAllInboxes(admin, allowedMailboxes, {
          query: String(body.query || ''),
          page: Number(body.page || 0),
          pageSize: Number(body.page_size || 50),
          sort: body.sort === 'oldest' ? 'oldest' : 'newest'
        })
      })
    }

    const mailbox = normalizeMailbox(body.mailbox_email)

    if (!mailbox) {
      return json({ error: 'Choose a valid @steadyhandsop.com mailbox.' }, 400)
    }

    const { data: mailboxRecord, error: mailboxRecordError } = await admin
      .from('sh_email_mailboxes')
      .select('email')
      .eq('email', mailbox)
      .eq('active', true)
      .maybeSingle()

    if (mailboxRecordError) throw mailboxRecordError

    if (!mailboxRecord) {
      return json({ error: 'Mailbox is not active or does not exist.' }, 404)
    }

    if (!isAdmin) {

      const { data: permissions, error } = await admin

        .from('sh_email_mailbox_permissions')

        .select('id')

        .eq('user_id', user.id)

        .eq('mailbox_email', mailbox)



      if (error) throw error

      if (!permissions?.length) {

        return json({ error: 'You do not have access to this mailbox.' }, 403)

      }

    }



    supportMailbox=mailbox
    const folder = String(body.folder || 'Inbox')

    const uid = String(body.uid || '')
    if(uid&&!/^-?\d+$/.test(uid))return json({error:'Invalid message identifier'},400)
    if(!['Inbox','Sent','Drafts','Starred','Archive','Junk','Trash'].includes(folder))return json({error:'Invalid folder'},400)



    switch (body.action) {
      case 'connection_test': {
        if(!isAdmin)return json({error:'Administrator access required'},403)
        try{
          const {conn}=await loginImap(mailbox);conn.close()
          await admin.from('sh_email_mailboxes').update({connection_status:'imap_verified',checked_at:new Date().toISOString()}).eq('email',mailbox)
          return json({data:{status:'imap_verified'}})
        }catch(e){
          await admin.from('sh_email_mailboxes').update({connection_status:'error',checked_at:new Date().toISOString()}).eq('email',mailbox)
          return json({error:'IMAP connection failed. Check provisioning and server secrets.'},400)
        }
      }

      case 'list': {
        const options = {
          query: String(body.query || ''),
          page: Number(body.page || 0),
          pageSize: Number(body.page_size || 50),
          sort: body.sort === 'oldest' ? 'oldest' as const : 'newest' as const
        }

        // Individual Inbox views always read directly from the requested Hostinger
        // mailbox. This guarantees that Mailboxes remain isolated.
        if (folder === 'Inbox') {
          const live = await listMail(mailbox, folder, options)
          await addKnownPreviews(admin, mailbox, folder, live.messages)

          // Replace the first-page Inbox snapshot for this mailbox only.
          // This also repairs any stale/cross-mailbox cache created by older builds.
          if (Number(options.page || 0) === 0 && !String(options.query || '').trim()) {
            const { error: deleteError } = await admin
              .from('sh_email_mail_cache')
              .delete()
              .eq('mailbox_email', mailbox)
              .eq('folder', 'Inbox')

            if (deleteError) {
              console.error('Inbox cache reset failed', mailbox, deleteError)
            } else {
              await upsertHeaderCache(admin, mailbox, 'Inbox', live.messages || []).catch(error =>
                console.error('Live Inbox cache refresh failed', mailbox, error)
              )
            }
          }

          return json({ data: live })
        }

        if (folder === 'Sent') {
          return json({data:await listSyncedSent(admin,mailbox,options)})
        }

        if (folder === 'Starred') {
          const ready = await cachedMailboxReady(admin, mailbox)
          if (ready) {
            return json({ data: await listCachedMail(admin, mailbox, folder, options) })
          }
        }

        return json({ data: await listMail(mailbox, folder, options) })
      }



      case 'counts': {
        const cached = await cachedUnreadCount(admin, mailbox)
        if (cached) return json({ data: cached })

        const live = await countUnread(mailbox)
        return json({ data: live })
      }



      case 'get': {
        const expected=String(body.message_id||'')
        try{
          const data=await getMailCached(admin,mailbox,uid,folder,expected)
          await rememberPreview(admin,mailbox,folder==='Starred'?'Inbox':folder,String(data.uid||uid),data)
          return json({data})
        }catch(error){
          const saved=await getMatchingSavedCopy(admin,mailbox,uid,folder,expected).catch(()=>null)
          if(!saved)throw error
          const problem=logMailProblem(errorRef,'get',error,mailbox)
          await recordSupportTicket(admin,errorRef,'get',problem,user.id,mailbox)
          return json({data:{...saved,warningCode:problem.code,warningRef:errorRef}})
        }
      }



      case 'get_attachment':

        return json({
          data: await getAttachment(
            mailbox,
            uid,
            folder,
            Number(body.attachment_index || 0),
            String(body.message_id || '')
          )
        })



      case 'mark_read':

        return json({ data: await setFlagCached(admin, mailbox, uid, folder, '\\Seen', true) })



      case 'mark_unread':

        return json({ data: await setFlagCached(admin, mailbox, uid, folder, '\\Seen', false) })



      case 'star':

        return json({ data: await setFlagCached(admin, mailbox, uid, folder, '\\Flagged', true) })



      case 'unstar':

        return json({ data: await setFlagCached(admin, mailbox, uid, folder, '\\Flagged', false) })



      case 'archive':

        return json({ data: await moveMailCached(admin, mailbox, uid, folder, 'Archive') })



      case 'move': {

        const target = String(body.target || '')

        if (!['Inbox', 'Archive', 'Junk', 'Trash'].includes(target)) {

          return json({ error: 'Invalid destination folder.' }, 400)

        }



        return json({

          data: await moveMailCached(

            admin,

            mailbox,

            uid,

            folder,

            target as 'Inbox' | 'Archive' | 'Junk' | 'Trash'

          )

        })

      }



      case 'delete':

        return json({ data: await deleteMailCached(admin, mailbox, uid, folder) })



      case 'sync_draft': {
        return json({data:await syncDraftMirror(admin,user.id,mailbox,String(body.draft_id||''))})
      }
      case 'sync_sent': {
        return json({data:await syncSentCopies(admin,user.id,mailbox)})
      }
      case 'send_status': {
        const attemptId=String(body.attempt_id||'')
        const draftId=String(body.draft_id||'')
        if(!uuidPattern.test(attemptId)||(draftId&&!uuidPattern.test(draftId)))return json({error:'Invalid send receipt identifier.'},400)
        const receipt=publicSendReceipt(await getSendReceipt(admin,user.id,mailbox,attemptId,draftId||undefined))
        if(receipt.status==='delivery_unknown')await recordSupportTicket(admin,attemptId,'send_status',new MailFailure(receipt.errorCode||'delivery_unknown',receipt.smtpStatus||null),user.id,mailbox)
        return json({data:receipt})
      }
      case 'send': {
        const receipt=await trackedSend(admin,user.id,mailbox,body)
        if(!body.attempt_id&&!receipt.ok)return json({error:receipt.status==='failed_before_data'||receipt.status==='rejected'?(mailProblemMessages[receipt.errorCode||'mail_unknown']||mailProblemMessages.mail_unknown):'Delivery was not confirmed. Check Sent before trying again.',errorCode:receipt.errorCode||'mail_unknown',errorRef:receipt.errorRef||receipt.attemptId},502)
        return json({data:receipt})
      }


      default:

        return json({ error: 'Unknown action.' }, 400)

    }

  } catch (error) {
    const problem=logMailProblem(errorRef,action,error,requestMailbox)
    if(supportAdmin&&supportUser)await recordSupportTicket(supportAdmin,errorRef,action,problem,supportUser,supportMailbox)
    const status=problem.code==='mail_timeout'?504:
      ['mail_connection','mail_busy','backup_unavailable'].includes(problem.code)?503:
      ['invalid_request','invalid_recipient','attachment_too_large'].includes(problem.code)?400:
      ['message_missing','attachment_missing'].includes(problem.code)?404:500
    return json({error:mailProblemMessages[problem.code]||mailProblemMessages.mail_unknown,
      errorCode:problem.code,errorRef,smtpStatus:problem.smtpStatus},status)

  }

})


