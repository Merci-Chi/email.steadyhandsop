import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'

const ALLOWED_ORIGIN = 'https://email.steadyhandsop.com'

const cors = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      'Content-Type': 'application/json'
    }
  })
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: cors })
  }

  try {
    const token = (req.headers.get('authorization') || '')
      .replace(/^Bearer\s+/i, '')

    if (!token) {
      return json({ error: 'Not signed in.' }, 401)
    }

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

    const {data:access}=await admin.from('sh_email_mail_access').select('active').eq('user_id',user.id).maybeSingle()
    if(!access?.active)return json({error:'No mailbox access.'},403)
    const body = await req.json().catch(() => ({}))
    const action = String(body?.action || '')

    if (action === 'public_key') {
      const publicKey = Deno.env.get('SH_EMAIL_VAPID_PUBLIC_KEY') || ''
      if (!publicKey) {
        return json({ error: 'Web Push VAPID public key is not configured.' }, 503)
      }
      return json({ public_key: publicKey })
    }

    if (action === 'register') {
      const subscription = body?.subscription || {}
      const endpoint = String(subscription?.endpoint || '').trim()
      const p256dh = String(subscription?.keys?.p256dh || '').trim()
      const auth = String(subscription?.keys?.auth || '').trim()

      let safeEndpoint=false;try{const u=new URL(endpoint);safeEndpoint=u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com','wns.windows.com'].some(h=>u.hostname===h||u.hostname.endsWith('.'+h)))}catch{}
      if (!safeEndpoint || !p256dh || !auth) {
        return json({ error: 'Invalid push subscription.' }, 400)
      }

      const { error } = await admin
        .from('sh_email_push_subscriptions')
        .upsert({
          user_id: user.id,
          endpoint,
          p256dh,
          auth,
          user_agent: req.headers.get('user-agent') || '',
          updated_at: new Date().toISOString()
        }, { onConflict: 'endpoint' })

      if (error) throw error

      return json({ ok: true })
    }

    if (action === 'unregister') {
      const endpoint = String(body?.endpoint || '').trim()
      if (!endpoint) return json({ ok: true })

      const { error } = await admin
        .from('sh_email_push_subscriptions')
        .delete()
        .eq('user_id', user.id)
        .eq('endpoint', endpoint)

      if (error) throw error

      return json({ ok: true })
    }

    return json({ error: 'Unknown action.' }, 400)
  } catch (error) {
    console.error(error)
    return json({
      error: error instanceof Error ? error.message : 'Push subscription request failed.'
    }, 500)
  }
})
