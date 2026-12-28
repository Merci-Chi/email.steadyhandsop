import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'
import webpush from 'npm:web-push@3.6.7'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status,headers:{'Content-Type':'application/json'}})
const domains = ['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com','wns.windows.com']

// There is deliberately no email content in this worker or its push payload.
const PRIVATE_SIGNAL = 'new-email'

function safeEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      domains.some(host => url.hostname === host || url.hostname.endsWith('.' + host))
  } catch { return false }
}
async function authorized(req: Request) {
  const secret = Deno.env.get('SH_EMAIL_PUSH_CRON_SECRET') || ''
  const stamp = req.headers.get('x-push-timestamp') || ''
  const signature = req.headers.get('x-push-signature') || ''
  if (req.method !== 'POST' || secret.length < 32 || !/^\d{10}$/.test(stamp) ||
      Math.abs(Math.floor(Date.now()/1000) - Number(stamp)) > 120 || !/^[a-f0-9]{64}$/.test(signature)) return false
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify'])
  const bytes = Uint8Array.from(signature.match(/../g)!.map(x => parseInt(x,16)))
  return crypto.subtle.verify('HMAC',key,bytes,encoder.encode('sh-email-push-cron:' + stamp))
}
function quote(value: string) {
  if (/[\r\n\0]/.test(value)) throw new Error('Invalid mailbox configuration')
  return '"' + value.replace(/\\/g,'\\\\').replace(/"/g,'\\"') + '"'
}

// STATUS reads only the IMAP counters, never the message headers or body.
async function mailboxStatus(mailbox: string) {
  const suffix = mailbox.split('@')[0].toUpperCase().replace(/[^A-Z0-9]+/g,'_')
  const setting = (key: string, fallback: string) => Deno.env.get('SH_MAIL_'+key+'_'+suffix) || Deno.env.get('SH_MAIL_'+key) || fallback
  const password = Deno.env.get('SH_MAIL_PASSWORD_'+suffix)
  if (!password) throw new Error('Missing mailbox credentials')
  let conn: Deno.TlsConn | undefined
  let timedOut = false
  const operation = async () => {
    conn = await Deno.connectTls({hostname:setting('IMAP_HOST','imap.hostinger.com'),port:Number(setting('IMAP_PORT','993'))})
    if (timedOut) { conn.close(); throw new Error('Timeout') }
    let buffer = ''
    const line = async () => {
      while (!buffer.includes('\r\n')) {
        const bytes = new Uint8Array(4096)
        const count = await conn!.read(bytes)
        if (count === null) throw new Error('IMAP closed')
        buffer += decoder.decode(bytes.subarray(0,count))
        if (buffer.length > 65536) throw new Error('IMAP response too large')
      }
      const i = buffer.indexOf('\r\n')
      const result = buffer.slice(0,i)
      buffer = buffer.slice(i+2)
      return result
    }
    const command = async (tag: string, value: string) => {
      const bytes = encoder.encode(tag + ' ' + value + '\r\n')
      let offset = 0
      while (offset < bytes.length) offset += await conn!.write(bytes.subarray(offset))
      const lines: string[] = []
      for (let i=0; i<80; i++) {
        const row = await line()
        if (row.startsWith(tag+' ')) {
          if (!row.startsWith(tag+' OK')) throw new Error('IMAP command failed')
          return lines
        }
        lines.push(row)
      }
      throw new Error('Unexpected IMAP response')
    }
    if (!(await line()).startsWith('* OK')) throw new Error('IMAP greeting failed')
    await command('a1','LOGIN '+quote(mailbox)+' '+quote(password))
    const rows = await command('a2','STATUS "INBOX" (UIDVALIDITY UIDNEXT)')
    const status = rows.find(row => /^\* STATUS\b/i.test(row)) || ''
    const validity = Number(status.match(/\bUIDVALIDITY\s+(\d+)/i)?.[1])
    const next = Number(status.match(/\bUIDNEXT\s+(\d+)/i)?.[1])
    if (!Number.isSafeInteger(validity) || validity < 1 || !Number.isSafeInteger(next) || next < 1) throw new Error('Invalid IMAP counters')
    return {validity,next}
  }
  let timer: number | undefined
  try {
    return await Promise.race([operation(),new Promise<never>((_,reject) => {
      timer = setTimeout(() => { timedOut=true; try {conn?.close()} catch {} reject(new Error('IMAP timeout')) },12000)
    })])
  } finally {clearTimeout(timer); try {conn?.close()} catch {}}
}

Deno.serve(async req => {
  try {
    if (!await authorized(req)) return json({error:'Unauthorized'},401)
    const publicKey = Deno.env.get('SH_EMAIL_VAPID_PUBLIC_KEY')
    const privateKey = Deno.env.get('SH_EMAIL_VAPID_PRIVATE_KEY')
    if (!publicKey || !privateKey) return json({error:'VAPID keys not configured'},503)
    webpush.setVapidDetails(Deno.env.get('SH_EMAIL_VAPID_SUBJECT') || 'https://email.steadyhandsop.com',publicKey,privateKey)
    const admin = createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const [boxes,access,permissions,subscriptions] = await Promise.all([
      admin.from('sh_email_mailboxes').select('email').eq('active',true),
      admin.from('sh_email_mail_access').select('user_id,role').eq('active',true),
      admin.from('sh_email_mailbox_permissions').select('user_id,mailbox_email'),
      admin.from('sh_email_push_subscriptions').select('id,user_id,endpoint,p256dh,auth')
    ])
    if (boxes.error || access.error || permissions.error || subscriptions.error) return json({error:'Unable to load push configuration'},500)
    const roles = new Map((access.data || []).map(row => [row.user_id,row.role]))
    const devices = (subscriptions.data || []).filter(row => roles.has(row.user_id) && safeEndpoint(row.endpoint))
    let checked=0, signaled=0, failed=0
    const targets = new Map<string,typeof devices[number]>()
    for (const box of boxes.data || []) {
      const mailbox = String(box.email).trim().toLowerCase()
      const permitted = devices.filter(device => roles.get(device.user_id)==='admin' ||
        (permissions.data || []).some(p => p.user_id===device.user_id && String(p.mailbox_email).toLowerCase()===mailbox))
      if (!permitted.length) continue
      try {
        const status = await mailboxStatus(mailbox)
        checked++
        const {data:state,error} = await admin.from('sh_email_private_push_state').select('uidvalidity,uidnext').eq('mailbox_email',mailbox).maybeSingle()
        if (error) throw error
        if (!state) {
          const result = await admin.from('sh_email_private_push_state').insert({mailbox_email:mailbox,uidvalidity:status.validity,uidnext:status.next})
          if (result.error && result.error.code!=='23505') throw result.error
          continue
        }
        if (Number(state.uidvalidity)===status.validity && Number(state.uidnext)>=status.next) continue
        // Compare-and-swap prevents a concurrent invocation from sending the same signal.
        const result = await admin.from('sh_email_private_push_state').update({uidvalidity:status.validity,uidnext:status.next,updated_at:new Date().toISOString()})
          .eq('mailbox_email',mailbox).eq('uidvalidity',state.uidvalidity).eq('uidnext',state.uidnext).select('mailbox_email')
        if (result.error) throw result.error
        if (result.data?.length && Number(state.uidvalidity)===status.validity && status.next>Number(state.uidnext))
          for (const device of permitted) targets.set(device.id,device)
      } catch { failed++ }
    }
    // One generic encrypted signal per authorized device, per run. No identifying email data.
    await Promise.all([...targets.values()].map(async device => {
      try {
        await webpush.sendNotification({endpoint:device.endpoint,keys:{p256dh:device.p256dh,auth:device.auth}},PRIVATE_SIGNAL,{TTL:120,timeout:8000,topic:'sh-email'})
        signaled++
      } catch (error: any) {
        failed++
        if ([404,410].includes(Number(error?.statusCode))) await admin.from('sh_email_push_subscriptions').delete().eq('id',device.id).eq('user_id',device.user_id)
      }
    }))
    return json({ok:failed===0,checked,signaled,failed},failed?502:200)
  } catch {return json({error:'Private push worker failed'},500)}
})
