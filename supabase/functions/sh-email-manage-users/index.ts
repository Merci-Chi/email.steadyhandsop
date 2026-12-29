import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'

const origin = 'https://email.steadyhandsop.com'
const cors = {
  'Access-Control-Allow-Origin':origin,
  'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Cache-Control':'no-store'
}
const json = (body:unknown,status=200) => Response.json(body,{status,headers:cors})
const companyAddress = (s:unknown) => {
  const email=String(s||'').trim().toLowerCase()
  return /^[^\s@<>,;]+@steadyhandsop\.com$/.test(email)&&email.length<=320?email:''
}
const uuid = (s:unknown) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(s))

// A service-only directory query joins only mail users and eligible team accounts.
// Do not download all Supabase Auth users or expose private account metadata.
async function directory(admin:any,userId:string){
  const rows:any[]=[]
  for(let offset=0;;offset+=500){
    const {data,error}=await admin.rpc('sh_email_access_directory',{p_actor:userId})
      .order('email').order('user_id').range(offset,offset+499)
    if(error)throw Error('Access directory unavailable')
    rows.push(...data)
    if(data.length<500)break
  }
  const users=rows.filter(r=>r.active).map(r=>({
    id:r.user_id,email:r.email,display_name:r.display_name,role:r.role,active:true,
    mailboxes:r.mailboxes,can_add:r.eligible
  }))
  const eligible=rows.filter(r=>r.eligible&&!r.active).map(r=>({
    id:r.user_id,email:r.email,display_name:r.display_name,role:r.team_role,team_role:r.team_role
  }))
  return {users,eligible}
}

Deno.serve(async req=>{
  if(req.headers.has('origin')&&req.headers.get('origin')!==origin)return json({error:'Origin not allowed'},403)
  if(req.method==='OPTIONS')return new Response('ok',{headers:cors})
  if(req.method!=='POST')return json({error:'Method not allowed'},405)
  try{
    const token=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,'')
    if(!token)return json({error:'Not signed in.'},401)
    const admin=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const {data:{user},error}=await admin.auth.getUser(token)
    if(error||!user)return json({error:'Not signed in.'},401)
    const [mail,team]=await Promise.all([
      admin.from('sh_email_mail_access').select('role,active').eq('user_id',user.id).maybeSingle(),
      admin.from('team_permissions').select('role,active').eq('user_id',user.id).maybeSingle()
    ])
    if(mail.error||team.error||mail.data?.active!==true||mail.data.role!=='admin'||team.data?.active!==true||team.data.role!=='ADMIN')
      return json({error:'Active team and email administrator access required.'},403)
    const body=await req.json(),action=body.action
    if(!['list','create_user','grant_access','set_permissions'].includes(action))return json({error:'Unknown operation.'},400)
    const available:string[]=[]
    for(let offset=0;;offset+=500){
      const {data,error}=await admin.from('sh_email_mailboxes').select('email').eq('active',true).order('email').range(offset,offset+499)
      if(error)throw Error('Mailboxes unavailable')
      available.push(...data.map(r=>r.email))
      if(data.length<500)break
    }
    if(action==='list'){
      const {users,eligible}=await directory(admin,user.id)
      const mailboxes=available.map(email=>({
        email,pending:false,users:users.filter(u=>u.mailboxes.includes(email)).map(({id,email,display_name,role})=>({id,email,display_name,role}))
      }))
      return json({users,mailboxes,eligible})
    }
    if(!Array.isArray(body.mailboxes))return json({error:'Choose mailboxes.'},400)
    const mailboxes=[...new Set<string>(body.mailboxes.map(companyAddress))]
    if((!mailboxes.length&&action!=='set_permissions')||!mailboxes.every(m=>available.includes(m)))
      return json({error:'Choose active company mailboxes.'},400)
    let target=body.user_id,created=null
    if(action==='create_user'){
      const email=companyAddress(body.email),display_name=String(body.display_name||'').trim().slice(0,120)
      if(!email||typeof body.password!=='string'||body.password.length<8)
        return json({error:'Enter a company email and a password of at least 8 characters.'},400)
      const {data,error}=await admin.auth.admin.createUser({
        email,password:body.password,email_confirm:true,user_metadata:{display_name,sh_email_force_setup:true}
      })
      if(error||!data.user)return json({error:'Unable to create login. Check for an existing account or password restrictions.'},400)
      target=data.user.id
      created={id:target,email,display_name,role:'user',mailboxes}
    }else if(!uuid(target)||target===user.id)return json({error:'Choose a different account.'},400)
    const {error:assignmentError}=await admin.rpc('sh_email_set_access',{
      p_actor:user.id,p_target:target,p_action:action,p_mailboxes:mailboxes
    })
    if(assignmentError)return json({error:created?'Login created. No mail access was granted. Check the team profile before granting access.':'Assignment refused. Refresh the team and verify access before retrying.'},400)
    return json({ok:true,mailboxes,...created?{user:created}:{}})
  }catch{
    // Never log request bodies, temporary passwords, or Auth errors.
    return json({error:'Mailbox access request failed.'},500)
  }
})
