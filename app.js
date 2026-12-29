import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4'

const ORIGIN = 'https://email.steadyhandsop.com'
if (location.origin !== ORIGIN) throw new Error('Secure email origin required')
const SUPABASE_URL = 'https://glonbvrcudwuzjundrii.supabase.co'
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_VZbed_uuOXSE744UrAfHXw_z2xDdYtr'
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
window.SHSupportGetClient=()=>supabase;
const $ = id => document.getElementById(id)
const email = $('email'), password = $('password'), form = $('auth-form')
const message = (value, error = false) => {
  $('message').textContent = value
  $('message').className = error ? 'error' : 'success'
}
let busy = false, otpEmail = '', passwordlessEmail = '', passwordlessUntil = 0
const buttons = ['submit','google','forgot','send-link','magic','verify-code','cancel-code','tab-signin','tab-signup']
function setBusy(value) {
  busy = value
  for (const id of buttons) $(id).disabled = value
  $('submit-label').textContent = value ? 'Please wait…' : 'Log in'
}
function consent() {
  if ($('agree-terms').checked) return true
  $('portal-terms-error').hidden = false
  $('portal-terms-label').classList.add('is-invalid')
  $('agree-terms').focus()
  return false
}
$('agree-terms').addEventListener('change', () => {
  if ($('agree-terms').checked) {
    $('portal-terms-error').hidden = true
    $('portal-terms-label').classList.remove('is-invalid')
  }
})
const rememberKey = 'steadyhands.savedEmail'
const legacyEmailKey = 'sh-email-company-email-saved-login'
try {
  const saved = localStorage.getItem(rememberKey) || localStorage.getItem(legacyEmailKey)
  if (saved) { email.value = saved; $('remember').checked = true }
} catch {}
function saveEmail() {
  try {
    if ($('remember').checked && email.value.trim()) localStorage.setItem(rememberKey, email.value.trim())
    else localStorage.removeItem(rememberKey)
    localStorage.removeItem(legacyEmailKey)
  } catch {}
}
$('remember').addEventListener('change', saveEmail)
email.addEventListener('input', () => {
  if ($('remember').checked) saveEmail()
  if (otpEmail && otpEmail !== email.value.trim().toLowerCase()) closeCode()
})
$('show-password').addEventListener('click', () => {
  const visible = password.type === 'password'
  password.type = visible ? 'text' : 'password'
  $('show-password').setAttribute('aria-pressed', String(visible))
  $('show-password').setAttribute('aria-label', visible ? 'Hide password' : 'Show password')
})
$('tab-signin').onclick = () => email.focus()
// Account creation belongs in the existing Client Portal; email access is provisioned separately.
$('tab-signup').onclick = () => location.assign('https://portal.steadyhandsop.com/login.html')

function showSetup(user) {
  $('auth-tabs').hidden = true
  $('google').hidden = true
  document.querySelector('.auth-divider').hidden = true
  form.hidden = true
  $('heading').textContent = 'Finish setup'
  $('setup-name').value = user.user_metadata?.display_name || ''
  $('setup-form').hidden = false
}
let routing = false
async function enter(session) {
  if (!session?.user || routing) return
  routing = true
  try {
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Your session has expired. Please log in again.')
    const { data: access, error } = await supabase.from('sh_email_mail_access')
      .select('active').eq('user_id', user.id).maybeSingle()
    if (error) throw new Error('Unable to check your mailbox access. Please try again.')
    if (!access?.active) {
      await supabase.auth.signOut({scope:'local'})
      throw new Error('This account is not authorized for Steady Hands Email. Contact your administrator.')
    }
    if (user.user_metadata?.sh_email_force_setup === true) { showSetup(user); return }
    location.replace('/mail.html')
  } finally { routing = false }
}
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || !consent()) return
  saveEmail(); message(''); setBusy(true)
  try {
    const { data, error } = await supabase.auth.signInWithPassword({email:email.value.trim().toLowerCase(),password:password.value})
    if (error) throw error
    if (!data.session) throw new Error('Please confirm your email or sign in again.')
    password.value = ''
    await enter(data.session)
  } catch (error) { message(error.message || 'Unable to log in.', true) }
  finally { setBusy(false) }
})
$('google').onclick = async () => {
  if (busy || !consent()) return
  saveEmail(); message(''); setBusy(true)
  try {
    const { error } = await supabase.auth.signInWithOAuth({provider:'google',options:{redirectTo:ORIGIN+'/',queryParams:{prompt:'select_account'}}})
    if (error) throw error
  } catch (error) { message(error.message || 'Google sign-in unavailable.', true); setBusy(false) }
}
$('forgot').onclick = () => {
  if (!email.reportValidity()) return
  saveEmail()
  location.assign('/reset-password.html?email='+encodeURIComponent(email.value.trim()))
}
function closeCode() {
  otpEmail = ''
  $('otp-panel').hidden = true
  $('login-code').value = ''
}
$('cancel-code').onclick = () => { closeCode(); message('') }
function passwordlessPanel(method,address,reused) {
  if (email.value.trim().toLowerCase() !== address) return
  if (method === 'code') {
    otpEmail = address
    $('otp-panel').hidden = false
    message(reused ? 'Enter the one-time code from your most recent sign-in email.' : 'Check your email for your one-time login code.')
    $('login-code').focus()
  } else {
    closeCode()
    message(reused ? 'Use the sign-in link in your most recent email.' : 'Check your email and click the sign-in link to log in.')
  }
}
async function requestPasswordless(method) {
  if (busy || !email.reportValidity() || !consent()) return
  const address = email.value.trim().toLowerCase()
  saveEmail(); closeCode(); message('')
  if (passwordlessEmail === address && Date.now() < passwordlessUntil) {
    passwordlessPanel(method,address,true); return
  }
  setBusy(true)
  try {
    const { error } = await supabase.auth.signInWithOtp({email:address,options:{emailRedirectTo:ORIGIN+'/',shouldCreateUser:false}})
    if (error) throw error
    passwordlessEmail = address
    passwordlessUntil = Date.now()+60000
    passwordlessPanel(method,address,false)
  } catch(error) { message(error.message || 'The sign-in email could not be sent.',true) }
  finally { setBusy(false) }
}
$('send-link').onclick = () => requestPasswordless('link')
$('magic').onclick = () => requestPasswordless('code')
$('verify-code').onclick = async () => {
  if (busy || !otpEmail || email.value.trim().toLowerCase() !== otpEmail || !consent()) return
  const token = $('login-code').value.replace(/\s+/g,'')
  if (!/^\d{6,12}$/.test(token)) { message('Enter the numeric code from your email.',true); return }
  setBusy(true)
  try {
    const {data,error} = await supabase.auth.verifyOtp({email:otpEmail,token,type:'email'})
    if(error) throw error
    if(!data.session) throw new Error('No session returned. Request a new code.')
    await enter(data.session)
  } catch(error) { message(error.message || 'Unable to verify the code.',true) }
  finally { setBusy(false) }
}
$('login-code').addEventListener('keydown',event => {
  if(event.key==='Enter'){event.preventDefault();$('verify-code').click()}
})
$('setup-form').addEventListener('submit',async event=>{
  event.preventDefault()
  const submit = event.currentTarget.querySelector('button[type=submit]')
  const name=$('setup-name').value.trim(), pw=$('setup-password').value
  if(!name||pw.length<8||pw!==$('setup-confirm').value){$('setup-message').textContent='Enter a display name and matching passwords of at least 8 characters.';return}
  submit.disabled=true
  try{
    const {data,error}=await supabase.auth.updateUser({password:pw,data:{display_name:name,sh_email_force_setup:false}})
    if(error)throw error
    if(!data.user)throw new Error('Unable to finish setup.')
    location.replace('/mail.html')
  }catch(error){$('setup-message').textContent=error.message||'Unable to finish setup.'}
  finally{submit.disabled=false}
})
$('setup-signout').onclick=async()=>{await supabase.auth.signOut({scope:'local'});location.replace('/')}
$('submit').disabled=false
if(new URLSearchParams(location.search).has('denied')) message('This account is not authorized for Steady Hands Email.',true)
try {
  const {data,error}=await supabase.auth.getSession()
  if(error)throw error
  if(data.session)await enter(data.session)
} catch(error){message(error.message||'Unable to restore your login.',true)}
