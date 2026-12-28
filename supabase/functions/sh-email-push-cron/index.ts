import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'
import webpush from 'npm:web-push@3.6.7'

type ImapPart = {
  line: string
  literal?: Uint8Array
}

class Reader {
  conn: Deno.TlsConn
  buffer = new Uint8Array(0)
  decoder = new TextDecoder()

  constructor(conn: Deno.TlsConn) {
    this.conn = conn
  }

  async readMore() {
    const chunk = new Uint8Array(16384)
    const n = await this.conn.read(chunk)
    if (n === null) throw new Error('IMAP connection closed.')
    const next = new Uint8Array(this.buffer.length + n)
    next.set(this.buffer)
    next.set(chunk.subarray(0, n), this.buffer.length)
    this.buffer = next
  }

  async line() {
    while (true) {
      for (let i = 0; i + 1 < this.buffer.length; i++) {
        if (this.buffer[i] === 13 && this.buffer[i + 1] === 10) {
          const line = this.decoder.decode(this.buffer.subarray(0, i))
          this.buffer = this.buffer.subarray(i + 2)
          return line
        }
      }
      await this.readMore()
    }
  }

  async bytes(length: number) {
    while (this.buffer.length < length) await this.readMore()
    const out = this.buffer.slice(0, length)
    this.buffer = this.buffer.subarray(length)
    return out
  }
}

const encoder = new TextEncoder()
const BOOTSTRAP_COUNT = 200
const NEW_MESSAGE_LIMIT = 100

function quote(value: string) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

async function writeLine(conn: Deno.TlsConn, value: string) {
  await conn.write(encoder.encode(value + '\r\n'))
}

async function imapCmd(
  conn: Deno.TlsConn,
  reader: Reader,
  tag: string,
  command: string
): Promise<ImapPart[]> {
  await writeLine(conn, `${tag} ${command}`)
  const parts: ImapPart[] = []

  while (true) {
    const line = await reader.line()
    const part: ImapPart = { line }
    const literal = line.match(/\{(\d+)\}$/)

    if (literal) {
      part.literal = await reader.bytes(Number(literal[1]))
      await reader.line()
    }

    parts.push(part)

    if (line.startsWith(`${tag} `)) {
      if (!new RegExp(`^${tag}\\s+OK\\b`, 'i').test(line)) {
        throw new Error(`IMAP command failed: ${line}`)
      }
      return parts
    }
  }
}

function mailSetting(mailbox:string,setting:string,fallback:string){
  const suffix=mailbox.split('@')[0].toUpperCase().replace(/[^A-Z0-9]+/g,'_')
  return Deno.env.get('SH_MAIL_'+setting+'_'+suffix)||Deno.env.get('SH_MAIL_'+setting)||fallback
}
function secretName(mailbox: string) {
  return `SH_MAIL_PASSWORD_${mailbox.split('@')[0].toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`
}

function credentials(mailbox: string) {
  const password =
    Deno.env.get(secretName(mailbox))

  if (!password) throw new Error(`Missing secret ${secretName(mailbox)}.`)
  return { user: mailbox, password }
}

function parseHeaders(bytes: Uint8Array) {
  const text = new TextDecoder().decode(bytes)
  const unfolded = text.replace(/\r?\n[ \t]+/g, ' ')
  const out: Record<string, string> = {}

  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    if (key && !(key in out)) out[key] = value
  }

  return out
}

function parseSearch(parts: ImapPart[]) {
  const line = parts.find(part => part.line.startsWith('* SEARCH'))?.line || '* SEARCH'
  return line
    .replace('* SEARCH', '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
}

function parseStatus(parts: ImapPart[]) {
  const line = parts.find(part => part.line.startsWith('* STATUS'))?.line || ''
  const unread = Number(line.match(/\bUNSEEN\s+(\d+)/i)?.[1] || 0)
  const uidNext = Number(line.match(/\bUIDNEXT\s+(\d+)/i)?.[1] || 0)
  const messages = Number(line.match(/\bMESSAGES\s+(\d+)/i)?.[1] || 0)
  return { unread, uidNext, messages }
}

function safeDate(value: string) {
  const d = new Date(String(value || ''))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function parseFetchedHeaders(parts: ImapPart[], mailbox: string) {
  const rows: any[] = []
  let currentUid = 0
  let currentFetchText = ''

  for (const part of parts) {
    const uidMatch = part.line.match(/\bUID\s+(\d+)/i)
    if (uidMatch?.[1]) {
      currentUid = Number(uidMatch[1])
      currentFetchText = part.line
    } else if (currentUid) {
      currentFetchText += ' ' + part.line
    }

    if (!part.literal || !currentUid) continue

    const headers = parseHeaders(part.literal)
    rows.push({
      mailbox_email: mailbox,
      folder: 'Inbox',
      uid: currentUid,
      sender: headers.from || 'Unknown sender',
      from_email: headers.from || '',
      to_email: headers.to || '',
      cc: headers.cc || '',
      subject: headers.subject || '(No subject)',
      date_text: headers.date || '',
      message_date: safeDate(headers.date || ''),
      message_id: headers['message-id'] || '',
      snippet: '',
      seen: /\\Seen/i.test(currentFetchText),
      flagged: /\\Flagged/i.test(currentFetchText),
      has_attachments: /BODYSTRUCTURE[\s\S]*(ATTACHMENT|FILENAME|NAME)/i.test(currentFetchText),
      updated_at: new Date().toISOString()
    })
  }

  return rows
}

async function fetchMailboxDelta(mailbox: string, lastUid: number) {
  const { user, password } = credentials(mailbox)
  const host = mailSetting(mailbox,'IMAP_HOST','imap.hostinger.com')
  const port = Number(mailSetting(mailbox,'IMAP_PORT','993'))

  const conn = await Deno.connectTls({ hostname: host, port })
  const reader = new Reader(conn)

  try {
    const greeting = await reader.line()
    if (!greeting.startsWith('* OK')) throw new Error('IMAP connection failed.')

    await imapCmd(conn, reader, 'a1', `LOGIN ${quote(user)} ${quote(password)}`)

    const statusParts = await imapCmd(
      conn,
      reader,
      'a2',
      'STATUS "INBOX" (MESSAGES UNSEEN UIDNEXT)'
    )
    const status = parseStatus(statusParts)

    await imapCmd(conn, reader, 'a3', 'SELECT "INBOX"')

    let targetUids: number[] = []
    let baseline = false

    if (lastUid <= 0) {
      baseline = true
      const all = parseSearch(await imapCmd(conn, reader, 'a4', 'UID SEARCH ALL'))
      targetUids = all.slice(-BOOTSTRAP_COUNT)
    } else {
      const newer = parseSearch(
        await imapCmd(conn, reader, 'a4', `UID SEARCH UID ${lastUid + 1}:*`)
      )
      targetUids = newer.slice(-NEW_MESSAGE_LIMIT)
    }

    let rows: any[] = []
    if (targetUids.length) {
      const parts = await imapCmd(
        conn,
        reader,
        'a5',
        `UID FETCH ${targetUids.join(',')} (UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)])`
      )
      rows = parseFetchedHeaders(parts, mailbox)
    }

    await imapCmd(conn, reader, 'z1', 'LOGOUT').catch(() => {})

    const maxUid = Math.max(
      lastUid,
      status.uidNext > 0 ? status.uidNext - 1 : 0,
      ...targetUids,
      0
    )

    return {
      rows,
      maxUid,
      unreadCount: status.unread,
      baseline
    }
  } finally {
    try { conn.close() } catch {}
  }
}

function unique<T>(values: T[]) {
  return [...new Set(values)]
}

async function syncMailbox(
  admin: ReturnType<typeof createClient>,
  mailbox: string,
  activeAdmins: string[],
  permissionRows: any[]
) {
  const { data: state, error: stateError } = await admin
    .from('sh_email_push_mail_state')
    .select('last_uid')
    .eq('mailbox_email', mailbox)
    .maybeSingle()

  if (stateError) throw stateError

  const { data: cachedRows, error: cachedRowsError } = await admin
    .from('sh_email_mail_cache')
    .select('uid')
    .eq('mailbox_email', mailbox)
    .eq('folder', 'Inbox')
    .limit(1)

  if (cachedRowsError) throw cachedRowsError

  // Older installs may already have last_uid state but no header cache.
  // Force a baseline seed in that case so the mailbox doesn't disappear.
  const hasHeaderCache = Array.isArray(cachedRows) && cachedRows.length > 0
  const lastUid = hasHeaderCache ? Number(state?.last_uid || 0) : 0
  const delta = await fetchMailboxDelta(mailbox, lastUid)

  if (delta.rows.length) {
    const { error: cacheError } = await admin
      .from('sh_email_mail_cache')
      .upsert(delta.rows, { onConflict: 'mailbox_email,folder,uid' })

    if (cacheError) throw cacheError
  }

  const { error: stateUpsertError } = await admin
    .from('sh_email_push_mail_state')
    .upsert({
      mailbox_email: mailbox,
      last_uid: delta.maxUid,
      unread_count: delta.unreadCount,
      last_synced_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }, { onConflict: 'mailbox_email' })

  if (stateUpsertError) throw stateUpsertError

  // First sync seeds the cache only. It intentionally does not notify about old mail.
  if (delta.baseline || !delta.rows.length) {
    return { mailbox, cached: delta.rows.length, sent: 0 }
  }

  const normalUsers = (permissionRows || [])
    .filter(row => String(row.mailbox_email || '').toLowerCase() === mailbox)
    .map(row => row.user_id)

  const recipientUserIds = unique([...activeAdmins, ...normalUsers])
  if (!recipientUserIds.length) {
    return { mailbox, cached: delta.rows.length, sent: 0 }
  }

  const { data: subscriptions, error: subscriptionError } = await admin
    .from('sh_email_push_subscriptions')
    .select('id,user_id,endpoint,p256dh,auth')
    .in('user_id', recipientUserIds)

  if (subscriptionError) throw subscriptionError

  let sent = 0

  for (const message of delta.rows) {
    const payload = JSON.stringify({
      title: `New email to ${mailbox}`,
      body: `From: ${message.from_email || message.sender} · ${message.subject}`,
      tag: `mail-${mailbox}-${message.uid}`,
      url: `/mail.html?mailbox=${encodeURIComponent(mailbox)}&folder=Inbox&uid=${encodeURIComponent(String(message.uid))}`
    })

    const pushResults = await Promise.allSettled(
      (subscriptions || []).map(async subscription => {
        try {
          await webpush.sendNotification({
            endpoint: subscription.endpoint,
            keys: {
              p256dh: subscription.p256dh,
              auth: subscription.auth
            }
          }, payload)
          return true
        } catch (error: any) {
          const statusCode = Number(error?.statusCode || 0)
          console.error('Push send failed', statusCode, error?.message || error)

          if (statusCode === 404 || statusCode === 410) {
            await admin
              .from('sh_email_push_subscriptions')
              .delete()
              .eq('id', subscription.id)
          }

          return false
        }
      })
    )

    sent += pushResults.filter(result =>
      result.status === 'fulfilled' && result.value === true
    ).length
  }

  return { mailbox, cached: delta.rows.length, sent }
}

Deno.serve(async req => {
  try {
    const expected = Deno.env.get('SH_EMAIL_PUSH_CRON_SECRET') || ''
    const supplied = req.headers.get('x-cron-secret') || ''

    if (!expected || supplied !== expected) {
      return new Response('Unauthorized', { status: 401 })
    }

    const vapidPublic = Deno.env.get('SH_EMAIL_VAPID_PUBLIC_KEY') || ''
    const vapidPrivate = Deno.env.get('SH_EMAIL_VAPID_PRIVATE_KEY') || ''
    const vapidSubject =
      Deno.env.get('SH_EMAIL_VAPID_SUBJECT') || 'mailto:admin@steadyhandsop.com'

    if (!vapidPublic || !vapidPrivate) {
      throw new Error('Web Push VAPID secrets are not configured.')
    }

    webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    const [
      { data: mailboxes, error: mailboxError },
      { data: accessRows, error: accessError },
      { data: permissionRows, error: permissionError }
    ] = await Promise.all([
      admin.from('sh_email_mailboxes').select('email').eq('active', true),
      admin.from('sh_email_mail_access').select('user_id,role,active'),
      admin.from('sh_email_mailbox_permissions').select('user_id,mailbox_email')
    ])

    if (mailboxError) throw mailboxError
    if (accessError) throw accessError
    if (permissionError) throw permissionError

    const activeAdmins = (accessRows || [])
      .filter(row =>
        row.active === true &&
        String(row.role || '').toLowerCase() === 'admin'
      )
      .map(row => row.user_id)

    const mailboxList = (mailboxes || [])
      .map(row => String(row.email || '').trim().toLowerCase())
      .filter(Boolean)

    const details: any[] = []

    // Keep each Hostinger IMAP session fully isolated. The cron runs in the
    // background, so deterministic mailbox separation is more important here
    // than parallelizing three small mailbox checks.
    for (const mailbox of mailboxList) {
      try {
        details.push(
          await syncMailbox(admin, mailbox, activeAdmins, permissionRows || [])
        )
      } catch (error: any) {
        details.push({
          mailbox,
          error: String(error?.message || error || 'Mailbox sync failed')
        })
      }
    }

    const sent = details.reduce((sum: number, row: any) => sum + Number(row.sent || 0), 0)
    const cached = details.reduce((sum: number, row: any) => sum + Number(row.cached || 0), 0)

    return new Response(JSON.stringify({
      ok: true,
      checked: mailboxList.length,
      cached,
      sent,
      details
    }), {
      headers: { 'Content-Type': 'application/json' }
    })
  } catch (error) {
    console.error(error)
    return new Response(JSON.stringify({
      error: error instanceof Error ? error.message : 'Push/cache cron failed.'
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    })
  }
})
