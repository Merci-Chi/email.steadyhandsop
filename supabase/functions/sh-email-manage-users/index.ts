import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'

const ALLOWED_ORIGIN = 'https://email.steadyhandsop.com'
const DOMAIN = '@steadyhandsop.com'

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

function normalizeMailbox(value: unknown) {
  const email = String(value || '').trim().toLowerCase()
  return email.endsWith(DOMAIN) ? email : ''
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

    const { data: currentAccess, error: currentAccessError } = await admin
      .from('sh_email_mail_access')
      .select('role,active')
      .eq('user_id', user.id)
      .maybeSingle()

    if (currentAccessError) throw currentAccessError

    if (
      !currentAccess?.active ||
      String(currentAccess.role || '').toLowerCase() !== 'admin'
    ) {
      return json({ error: 'Admin access required.' }, 403)
    }

    const body = await req.json()
    const action = String(body?.action || '')

    if (action === 'list') {
      const [
        accessResult,
        mailboxesResult,
        permissionsResult,
        authUsersResult
      ] = await Promise.all([
        admin
          .from('sh_email_mail_access')
          .select('user_id,role,active')
          .eq('active', true),

        admin
          .from('sh_email_mailboxes')
          .select('email,active,created_at')
          .eq('active', true)
          .order('email'),

        admin
          .from('sh_email_mailbox_permissions')
          .select('user_id,mailbox_email'),

        admin.auth.admin.listUsers({
          page: 1,
          perPage: 1000
        })
      ])

      if (accessResult.error) throw accessResult.error
      if (mailboxesResult.error) throw mailboxesResult.error
      if (permissionsResult.error) throw permissionsResult.error
      if (authUsersResult.error) throw authUsersResult.error

      const activeMailboxes = (mailboxesResult.data || [])
        .map(row => normalizeMailbox(row.email))
        .filter(Boolean)

      const permissionRows = permissionsResult.data || []
      const authUsers = authUsersResult.data?.users || []

      const authUserMap = new Map(
        authUsers.map(authUser => [authUser.id, authUser])
      )

      const users = (accessResult.data || []).map(access => {
        const authUser = authUserMap.get(access.user_id)
        const email = String(authUser?.email || '').toLowerCase()
        const role = String(access.role || 'user').toLowerCase()
        const isAdmin = role === 'admin'

        const assignedMailboxes = isAdmin
          ? activeMailboxes
          : [
              ...new Set(
                permissionRows
                  .filter(row => row.user_id === access.user_id)
                  .map(row => normalizeMailbox(row.mailbox_email))
                  .filter(mailbox => activeMailboxes.includes(mailbox))
              )
            ]

        return {
          id: access.user_id,
          email,
          display_name:
            authUser?.user_metadata?.display_name ||
            email.split('@')[0] ||
            'User',
          role,
          active: access.active === true,
          mailboxes: assignedMailboxes
        }
      })

      const mailboxes = activeMailboxes.map(email => {
        const usersWithAccess = users.filter(u =>
          u.role === 'admin' || u.mailboxes.includes(email)
        )

        return {
          email,
          pending: false,
          users: usersWithAccess.map(u => ({
            id: u.id,
            email: u.email,
            display_name: u.display_name,
            role: u.role
          }))
        }
      })

      return json({
        users,
        mailboxes
      })
    }

    if (action === 'set_permissions') {
      const targetUserId = String(body.user_id || '')

      const requestedMailboxes = Array.isArray(body.mailboxes)
        ? [
            ...new Set(
              body.mailboxes
                .map(normalizeMailbox)
                .filter(Boolean)
            )
          ]
        : []

      if (!targetUserId) {
        return json({ error: 'Missing user.' }, 400)
      }

      const { data: targetAccess, error: targetAccessError } = await admin
        .from('sh_email_mail_access')
        .select('role,active')
        .eq('user_id', targetUserId)
        .maybeSingle()

      if (targetAccessError) throw targetAccessError

      if (!targetAccess?.active) {
        return json({ error: 'User is not active.' }, 400)
      }

      if (String(targetAccess.role || '').toLowerCase() === 'admin') {
        return json({
          ok: true,
          admin: true,
          message: 'Admins automatically have access to all active mailboxes.'
        })
      }

      const { data: realMailboxes, error: realMailboxError } = await admin
        .from('sh_email_mailboxes')
        .select('email')
        .eq('active', true)

      if (realMailboxError) throw realMailboxError

      const allowedSet = new Set(
        (realMailboxes || [])
          .map(row => normalizeMailbox(row.email))
          .filter(Boolean)
      )

      const validMailboxes = requestedMailboxes.filter(email =>
        allowedSet.has(email)
      )

      const { error: deleteError } = await admin
        .from('sh_email_mailbox_permissions')
        .delete()
        .eq('user_id', targetUserId)

      if (deleteError) throw deleteError

      if (validMailboxes.length) {
        const { error: insertError } = await admin
          .from('sh_email_mailbox_permissions')
          .insert(
            validMailboxes.map(mailbox_email => ({
              user_id: targetUserId,
              mailbox_email
            }))
          )

        if (insertError) throw insertError
      }

      return json({
        ok: true,
        mailboxes: validMailboxes
      })
    }

    if (action === 'create_user') {
      const email = String(body.email || '')
        .trim()
        .toLowerCase()

      const displayName = String(body.display_name || '').trim()
      const password = String(body.password || '')

      const requestedMailboxes = Array.isArray(body.mailboxes)
        ? [
            ...new Set(
              body.mailboxes
                .map(normalizeMailbox)
                .filter(Boolean)
            )
          ]
        : []

      if (!email.endsWith(DOMAIN)) {
        return json({
          error: 'New company users must use @steadyhandsop.com.'
        }, 400)
      }

      if (password.length < 8) {
        return json({
          error: 'Temporary password must be at least 8 characters.'
        }, 400)
      }

      const { data: realMailboxes, error: realMailboxError } = await admin
        .from('sh_email_mailboxes')
        .select('email')
        .eq('active', true)

      if (realMailboxError) throw realMailboxError

      const allowedSet = new Set(
        (realMailboxes || [])
          .map(row => normalizeMailbox(row.email))
          .filter(Boolean)
      )

      const validMailboxes = requestedMailboxes.filter(email =>
        allowedSet.has(email)
      )

      const { data: created, error: createError } =
        await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            display_name: displayName,
            sh_email_force_setup: true
          }
        })

      if (createError) throw createError
      if (!created.user) {
        throw new Error('User was not created.')
      }

      const { error: accessInsertError } = await admin
        .from('sh_email_mail_access')
        .insert({
          user_id: created.user.id,
          mailbox_email: email,
          active: true,
          role: 'user'
        })

      if (accessInsertError) throw accessInsertError

      if (validMailboxes.length) {
        const { error: permissionInsertError } = await admin
          .from('sh_email_mailbox_permissions')
          .insert(
            validMailboxes.map(mailbox_email => ({
              user_id: created.user.id,
              mailbox_email
            }))
          )

        if (permissionInsertError) throw permissionInsertError
      }

      return json({
        ok: true,
        user: {
          id: created.user.id,
          email: created.user.email,
          display_name: displayName,
          role: 'user',
          mailboxes: validMailboxes
        }
      })
    }

    return json({ error: 'Unknown action.' }, 400)
  } catch (error) {
    console.error(error)

    return json({
      error:
        error instanceof Error
          ? error.message
          : 'Admin request failed.'
    }, 500)
  }
})
