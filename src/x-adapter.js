(() => {
  const XW = (globalThis.__XWriter ||= {})

  function snowflakeId(url) {
    const segment = String(url || '').split('/')[3] || ''
    return /^\d+$/.test(segment) ? BigInt(segment) : null
  }

  function compareSnowflakeDesc(a, b) {
    const idA = snowflakeId(a.url)
    const idB = snowflakeId(b.url)
    if (idA !== null && idB !== null) {
      if (idA === idB) return 0
      return idB > idA ? 1 : -1
    }
    return String(b.url || '').localeCompare(String(a.url || ''))
  }

  function mergePosts(existing, found, limit = 40) {
    if (!found.length) return { posts: existing, changed: false }
    const map = new Map()
    for (const post of existing) map.set(post.url, post)
    for (const post of found) map.set(post.url, post)
    const next = [...map.values()].sort(compareSnowflakeDesc).slice(0, limit)
    const changed =
      next.length !== existing.length ||
      next.some((post, index) => post.url !== existing[index].url || post.text !== existing[index].text)
    return { posts: next, changed }
  }

  function collectProfilePosts(doc, account) {
    if (!account) return []
    const found = []
    const prefix = account + '/status/'
    for (const article of doc.querySelectorAll('article')) {
      const url = article.querySelector('a[href*="/status/"]')?.pathname
      if (!url?.toLowerCase().startsWith(prefix)) continue
      const text = article.querySelector('[data-testid=tweetText],div[dir=auto].font-normal.text-body')?.textContent
      if (url && text) found.push({ url: url.split('/').slice(0, 4).join('/'), text })
    }
    return found
  }

  function findAccountHandle(doc) {
    const link = doc.querySelector('nav a[aria-label="Profile"],a[data-testid=AppTabBar_Profile_Link]')
    if (!link?.pathname) return null
    return { account: link.pathname.toLowerCase(), href: link.pathname }
  }

  function isLoggedOut(doc) {
    return Boolean(doc.querySelector('a[href="/login"],a[href="/i/flow/login"]'))
  }

  function findComposerTextarea(doc) {
    return doc.querySelector('main form textarea[aria-multiline=true]')
  }

  function findPostButton(form) {
    if (!form) return null
    const buttons = [...form.querySelectorAll('button:not([aria-label]):not(#xw-save):not(#xw-queue)')]
    return buttons.at(-1) || null
  }

  function hasAttachmentsOrPoll(form) {
    if (!form) return false
    return Boolean(
      form.querySelector('input[type=file]')?.files?.length ||
      form.querySelector('button[aria-label*="Remove media"],button[aria-label*="Remove poll"]')
    )
  }

  function setTextareaValue(editor, text) {
    editor.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  }

  function markComposerPath(form) {
    form.setAttribute('xw-form', '')
    if (form.parentElement) form.parentElement.setAttribute('xw-stage', '')
    for (let node = form.parentElement; node && node !== document.body; node = node.parentElement) {
      node.setAttribute('xw-path', '')
    }
  }

  function clearComposerPath(doc, form) {
    doc.querySelectorAll('[xw-path]').forEach(n => n.removeAttribute('xw-path'))
    doc.querySelectorAll('[xw-stage]').forEach(n => n.removeAttribute('xw-stage'))
    doc.querySelectorAll('[xw-post-bar]').forEach(n => n.removeAttribute('xw-post-bar'))
    form?.removeAttribute('xw-form')
  }

  /**
   * Decides whether a user click or Cmd/Ctrl+Enter should trigger slot reservation.
   */
  function isSubmissionEvent(event, form) {
    if (!event || !event.isTrusted || !form) return false
    if (event.type === 'click') {
      return Boolean(event.target?.closest?.('[xw-post]'))
    }
    if (event.type === 'keydown') {
      return Boolean((event.metaKey || event.ctrlKey) && event.key === 'Enter' && form.contains(event.target))
    }
    return false
  }

  const api = {
    compareSnowflakeDesc,
    mergePosts,
    collectProfilePosts,
    findAccountHandle,
    isLoggedOut,
    findComposerTextarea,
    findPostButton,
    hasAttachmentsOrPoll,
    setTextareaValue,
    markComposerPath,
    clearComposerPath,
    isSubmissionEvent,
  }
  XW.xAdapter = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
