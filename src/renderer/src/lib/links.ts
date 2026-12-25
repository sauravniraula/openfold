const EXTERNAL = /^(https?|mailto):/i

/** Sends links in rendered Markdown and in HTML previews to the system browser. */
export function openLinksOutside() {
  document.addEventListener('click', (e) => {
    const a = (e.target as Element).closest?.<HTMLAnchorElement>('.markdown-body a[href]')
    if (!a) return
    // In-document anchors keep working; everything else must not navigate the app.
    if (a.getAttribute('href')!.startsWith('#')) return
    e.preventDefault()
    if (EXTERNAL.test(a.href)) window.api.openExternal(a.href)
  }, true)
  window.addEventListener('message', (e) => {
    const url: unknown = e.data?.canvasOpen
    // Pages may only open links in response to a real click, never on their own.
    if (typeof url === 'string' && EXTERNAL.test(url) && navigator.userActivation?.isActive !== false) window.api.openExternal(url)
  })
}
