/* Keep a tab-local sidebar scroll position across full-page navigation.
   Dynamic mailbox and admin links can change the height after the page loads. */
(() => {
  const sidebar = document.getElementById('mailSidebar')
  if (!sidebar) return
  const key = 'sh-email-sidebar-scroll-v1'
  let target = 0
  try { target = Math.max(0, Number(sessionStorage.getItem(key)) || 0) } catch {}
  let restoring = target > 0
  let frame = 0
  const store = () => {
    try { sessionStorage.setItem(key, String(Math.max(0, sidebar.scrollTop))) } catch {}
  }
  const restore = () => {
    if (!restoring) return
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (restoring) sidebar.scrollTop = target
    })
  }
  // Never force a stale position after the user deliberately scrolls.
  const userTakesOver = () => {
    restoring = false
    cancelAnimationFrame(frame)
  }
  for (const event of ['wheel','touchstart','pointerdown','keydown']) {
    sidebar.addEventListener(event,userTakesOver,{passive:true})
  }
  sidebar.addEventListener('scroll',()=>{if(!restoring)store()},{passive:true})
  sidebar.addEventListener('click',event=>{
    const link=event.target.closest?.('a[href]')
    if(link){userTakesOver();store()}
  },true)
  window.addEventListener('pagehide',()=>{if(!restoring)store()})
  if(typeof ResizeObserver==='function'){
    const observer=new ResizeObserver(restore)
    observer.observe(sidebar)
    for(const child of sidebar.children)observer.observe(child)
  }
  if(typeof MutationObserver==='function'){
    new MutationObserver(restore).observe(sidebar,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','class']})
  }
  window.addEventListener('pageshow',restore)
  restore()
})()
