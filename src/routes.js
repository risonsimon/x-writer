(() => {
  const XW = (globalThis.__XWriter ||= {})

  const isHome = pathname => /^\/(home\/?)?$/.test(pathname)
  const isComposing = pathname => /^\/compose\/(post|tweet)\/?$/.test(pathname)
  const isBlocked = pathname => /^\/(notifications|explore|search|i\/trends)(\/|$)/.test(pathname)
  const isProfile = (pathname, account) => Boolean(account) && pathname.toLowerCase() === account

  function findNativeNavLink(doc, path) {
    const target = path.toLowerCase()
    const links = doc.querySelectorAll('nav a[href], header a[href]')
    for (const link of links) {
      if (link.pathname && link.pathname.toLowerCase() === target) return link
    }
    return null
  }

  /**
   * Perform an instant SPA navigation inside X without triggering a full page reload.
   * Returns true if handled client-side, false to let standard link navigation proceed.
   */
  function navigateSpa(path, { doc = document, win = window } = {}) {
    if (!path || !path.startsWith('/')) return false

    const nativeLink = findNativeNavLink(doc, path)
    if (nativeLink) {
      nativeLink.click()
      return true
    }

    // XChat (/i/chat) can live outside the home SPA router; let native navigation load it
    // when X does not expose a live nav anchor for it.
    if (path === '/i/chat') return false

    if (win.location && win.location.pathname === path) return true
    win.history.pushState(null, '', path)
    win.dispatchEvent(new win.PopStateEvent('popstate'))
    return true
  }

  const api = { isHome, isComposing, isBlocked, isProfile, findNativeNavLink, navigateSpa }
  XW.routes = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
