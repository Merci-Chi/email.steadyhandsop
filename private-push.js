// Only register a device after explicit user permission. No mailbox data is sent.
export function createPrivatePush(supabase, url, publishableKey) {
  async function request(payload) {
    const {data:{session}}=await supabase.auth.getSession()
    if(!session?.access_token)throw new Error('Your session expired. Please sign in again.')
    const response=await fetch(url+'/functions/v1/sh-email-push-subscribe',{
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':publishableKey},
      body:JSON.stringify(payload)
    })
    const result=await response.json().catch(()=>({}))
    if(!response.ok)throw new Error(result.error||'Unable to configure private notifications.')
    return result
  }
  const bytes=key=>Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-key.length%4)%4)),c=>c.charCodeAt(0))
  async function register() {
    if(!window.isSecureContext||!('serviceWorker' in navigator)||!('PushManager' in window))
      throw new Error('Private background notifications require HTTPS and a supported browser.')
    const reg=await navigator.serviceWorker.ready
    const key=bytes((await request({action:'public_key'})).public_key||'')
    if(key.length!==65)throw new Error('The notification key is not configured correctly.')
    let sub=await reg.pushManager.getSubscription()
    if(sub && sub.options.applicationServerKey && !key.every((v,i)=>v===new Uint8Array(sub.options.applicationServerKey)[i])){
      await request({action:'unregister',endpoint:sub.endpoint}).catch(()=>{})
      await sub.unsubscribe()
      sub=null
    }
    if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key})
    await request({action:'register',subscription:sub.toJSON()})
    return sub
  }
  async function unregister() {
    try {
      const reg=await navigator.serviceWorker?.getRegistration()
      const sub=await reg?.pushManager?.getSubscription()
      if(sub){
        await request({action:'unregister',endpoint:sub.endpoint}).catch(()=>{})
        await sub.unsubscribe()
      }
      for(const n of await reg?.getNotifications?.()||[])n.close()
    }catch{}
  }
  return {register,unregister}
}
