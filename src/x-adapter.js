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

  function findDialogComposerTextarea(doc) {
    return doc.querySelector('[role=dialog] form textarea[aria-multiline=true]')
  }

  function findPostButton(form) {
    if (!form) return null
    const buttons = [...form.querySelectorAll('button:not([aria-label]):not(#xw-save):not(#xw-queue):not(#xw-bold):not(#xw-italic):not(#xw-update):not(#xw-edit-cancel):not(#xw-edit-delete)')]
    return buttons.at(-1) || null
  }

  function findComposerOverlay(editor) {
    if (!editor?.parentElement) return null
    return editor.parentElement.querySelector(':scope > div[aria-hidden="true"]') || null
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

  const SCHED_API_CACHE_KEY = 'xw:sched-api'
  const NOTETWEET_QID_CACHE_KEY = 'xw:notetweet-qid'
  const HIDDEN_SCHEDULED_STATES = new Set(['Canceled', 'Completed', 'Dismissed', 'Draft'])
  const SCHEDULED_MUTATION_URL_RE =
    /\/graphql\/[^/]+\/(scheduleTweetCreateMutation|scheduleTweetUpdateMutation|deleteScheduledTweetMutation|CreateScheduledTweet|EditScheduledTweet|DeleteScheduledTweet)(?:[?#]|$)/
  let cachedScheduledApi = null
  let cachedNoteTweetQid = null

  function extractScheduledMutationOp(urlString) {
    const match = SCHEDULED_MUTATION_URL_RE.exec(String(urlString || ''))
    return match ? match[1] : null
  }

  function getCsrfToken(cookieStr = typeof document !== 'undefined' ? document.cookie : '') {
    const match = /(?:^|;\s*)ct0=([^;]+)/.exec(String(cookieStr || ''))
    return match ? decodeURIComponent(match[1]) : null
  }

  function extractBearerToken(text) {
    if (!text) return null
    const match = /(?:Bearer\s+|["'`])(AAAAA[A-Za-z0-9%_-]{60,})/.exec(text)
    return match ? 'Bearer ' + match[1] : null
  }

  function extractOperationQueryId(text, opName) {
    if (!text || !text.includes(opName)) return null
    const escaped = opName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const forward = new RegExp(
      `id\\s*:\\s*["'\`]([A-Za-z0-9_-]{15,})["'\`](?:\\{[^{}]*\\}|[^{}]){0,160}name\\s*:\\s*["'\`]${escaped}["'\`]`
    ).exec(text)
    if (forward) return forward[1]
    const reverse = new RegExp(
      `name\\s*:\\s*["'\`]${escaped}["'\`](?:\\{[^{}]*\\}|[^{}]){0,160}id\\s*:\\s*["'\`]([A-Za-z0-9_-]{15,})["'\`]`
    ).exec(text)
    return reverse ? reverse[1] : null
  }

  function extractScheduledQueryId(text) {
    return extractOperationQueryId(text, 'scheduledPostsQuery')
  }

  function extractScheduleUpdateQueryId(text) {
    return extractOperationQueryId(text, 'scheduleTweetUpdateMutation')
  }

  function extractScheduleDeleteQueryId(text) {
    return extractOperationQueryId(text, 'deleteScheduledTweetMutation')
  }

  function extractNoteTweetQueryId(text) {
    return extractOperationQueryId(text, 'createTweetNoteTweetMutation')
  }

  function extractScheduledChunkImport(text) {
    if (!text) return null
    const idx = text.indexOf('composer-scheduled-posts')
    if (idx >= 0) {
      const windowText = text.slice(Math.max(0, idx - 400), idx + 200)
      const match = /import\(["'`](\.\/[^"'`]+\.js)["'`]\)/.exec(windowText)
      if (match) return match[1]
    }
    const fallback = /import\(["'`](\.\/[^"'`]+\.js)["'`]\)[^;]{0,200}["'`]ScheduledPosts["'`]/.exec(text)
    return fallback ? fallback[1] : null
  }

  function extractReexportImports(text) {
    if (!text) return []
    const out = []
    for (const match of text.matchAll(/from\s*["'`](\.\/[^"'`]+\.js)["'`]/g)) {
      if (!match[1].includes('startup-vendor')) out.push(match[1])
    }
    return out
  }

  function parseRichtextTags(richtextOptions, text) {
    if (XW.richtext?.fromRichtextOptions) {
      return XW.richtext.fromRichtextOptions(richtextOptions, text)
    }
    const tags = richtextOptions?.richtext_tags
    if (!Array.isArray(tags) || !tags.length) return []
    const out = []
    for (const tag of tags) {
      if (!tag || !Array.isArray(tag.richtext_types)) continue
      const bold = tag.richtext_types.includes('Bold')
      const italic = tag.richtext_types.includes('Italic')
      const start = Math.max(0, Math.min(text.length, Number(tag.from_index)))
      const end = Math.max(0, Math.min(text.length, Number(tag.to_index)))
      if ((bold || italic) && start < end) out.push({ start, end, bold, italic })
    }
    return out.toSorted((a, b) => a.start - b.start || a.end - b.end)
  }

  function spansEqual(a, b) {
    const listA = Array.isArray(a) ? a : []
    const listB = Array.isArray(b) ? b : []
    if (listA.length !== listB.length) return false
    return listA.every(
      (s, i) => s.start === listB[i].start && s.end === listB[i].end && Boolean(s.bold) === Boolean(listB[i].bold) && Boolean(s.italic) === Boolean(listB[i].italic)
    )
  }

  function parseScheduledPosts(payload) {
    const list = payload?.data?.viewer_v2?.scheduled_tweet_list ?? payload?.data?.viewer?.scheduled_tweet_list
    if (!Array.isArray(list)) return []
    const items = []
    for (const entry of list) {
      const id = entry?.rest_id
      if (!id) continue
      const state = entry.scheduling_info?.state || 'Scheduled'
      if (HIDDEN_SCHEDULED_STATES.has(state)) continue
      const rawTime = Number(entry.scheduling_info?.execute_at)
      const executeAt = Number.isFinite(rawTime) && rawTime > 0 ? (rawTime < 1e12 ? rawTime * 1000 : rawTime) : null
      const req = entry.tweet_create_request || {}
      const rawText = String(req.status ?? req.text ?? '')
      const spans = parseRichtextTags(req.richtext_options, rawText)
      const text = spans.length ? rawText : rawText.trim()
      const mediaIds = Array.isArray(req.media_ids) && req.media_ids.length
        ? req.media_ids.map(String)
        : Array.isArray(entry.media_entities_results)
          ? entry.media_entities_results.map(m => m?.result?.media_id).filter(Boolean).map(String)
          : []
      const hasMedia = Boolean(
        mediaIds.length ||
        (Array.isArray(entry.media_entities_results) && entry.media_entities_results.length) ||
        (Array.isArray(req.media?.media_entities) && req.media.media_entities.length)
      )
      const attachmentUrl = typeof req.attachment_url === 'string' && req.attachment_url ? req.attachment_url : null
      const item = { id: String(id), text, executeAt, state, hasMedia }
      if (spans.length) item.spans = spans
      if (mediaIds.length) item.mediaIds = mediaIds
      if (attachmentUrl) item.attachmentUrl = attachmentUrl
      items.push(item)
    }
    return items.toSorted((a, b) => {
      if (a.executeAt !== null && b.executeAt !== null && a.executeAt !== b.executeAt) {
        return a.executeAt - b.executeAt
      }
      if (a.executeAt !== null && b.executeAt === null) return -1
      if (a.executeAt === null && b.executeAt !== null) return 1
      return a.id.localeCompare(b.id)
    })
  }

  function scheduledPostsEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every(
      (item, i) =>
        item.id === b[i].id &&
        item.text === b[i].text &&
        item.executeAt === b[i].executeAt &&
        item.state === b[i].state &&
        Boolean(item.hasMedia) === Boolean(b[i].hasMedia) &&
        (item.attachmentUrl || null) === (b[i].attachmentUrl || null) &&
        spansEqual(item.spans, b[i].spans)
    )
  }

  function listLoadedXWebScripts() {
    const urls = new Set()
    if (typeof performance !== 'undefined' && performance.getEntriesByType) {
      for (const entry of performance.getEntriesByType('resource')) {
        if (entry.name?.includes('/x-web/') && entry.name.endsWith('.js')) urls.add(entry.name)
      }
    }
    if (typeof document !== 'undefined') {
      for (const script of document.querySelectorAll('script[src]')) {
        if (script.src?.includes('/x-web/') && script.src.endsWith('.js')) urls.add(script.src)
      }
    }
    return [...urls]
  }

  function readCachedApi(entryUrl, session) {
    if (cachedScheduledApi && (!entryUrl || cachedScheduledApi.entryUrl === entryUrl)) {
      return cachedScheduledApi
    }
    try {
      const raw = session?.getItem?.(SCHED_API_CACHE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (parsed?.bearer && parsed?.queryId && (!entryUrl || parsed.entryUrl === entryUrl)) {
        cachedScheduledApi = parsed
        return parsed
      }
    } catch {}
    return null
  }

  function writeCachedApi(value, session) {
    cachedScheduledApi = value
    try {
      if (value) session?.setItem?.(SCHED_API_CACHE_KEY, JSON.stringify(value))
      else session?.removeItem?.(SCHED_API_CACHE_KEY)
    } catch {}
  }

  async function discoverScheduledPostsApi({
    force = false,
    fetchFn = fetch,
    getScriptUrls = listLoadedXWebScripts,
    session = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  } = {}) {
    const urls = getScriptUrls()
    const entryUrl = urls.find(u => u.includes('entry-client')) || null
    if (!force) {
      const cached = readCachedApi(entryUrl, session)
      if (cached) return cached
    }
    if (!urls.length) return null

    const fetchText = async url => {
      try {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) })
        return res.ok ? await res.text() : ''
      } catch {
        return ''
      }
    }

    // Prioritize startup chunk first so bearer discovery is fast even on partial loads.
    const ordered = urls.toSorted((a, b) => {
      const score = u => (u.includes('startup-') && !u.includes('vendor') ? 0 : u.includes('entry-client') ? 1 : 2)
      return score(a) - score(b)
    })

    const results = await Promise.all(ordered.map(async url => [url, await fetchText(url)]))

    let bearer = null
    let queryId = null
    let updateQueryId = null
    let deleteQueryId = null
    let schedEntryUrl = null

    for (const [url, text] of results) {
      if (!bearer) bearer = extractBearerToken(text)
      if (!queryId) queryId = extractScheduledQueryId(text)
      if (!updateQueryId) updateQueryId = extractScheduleUpdateQueryId(text)
      if (!deleteQueryId) deleteQueryId = extractScheduleDeleteQueryId(text)
      if (!schedEntryUrl) {
        const rel = extractScheduledChunkImport(text)
        if (rel) schedEntryUrl = new URL(rel, url).href
      }
    }

    if ((!queryId || !updateQueryId || !deleteQueryId) && schedEntryUrl) {
      const entryText = await fetchText(schedEntryUrl)
      if (!queryId) queryId = extractScheduledQueryId(entryText)
      if (!updateQueryId) updateQueryId = extractScheduleUpdateQueryId(entryText)
      if (!deleteQueryId) deleteQueryId = extractScheduleDeleteQueryId(entryText)
      if (!queryId || !updateQueryId || !deleteQueryId) {
        for (const rel of extractReexportImports(entryText)) {
          const reexportUrl = new URL(rel, schedEntryUrl).href
          const reexportText = await fetchText(reexportUrl)
          if (!queryId) queryId = extractScheduledQueryId(reexportText)
          if (!updateQueryId) updateQueryId = extractScheduleUpdateQueryId(reexportText)
          if (!deleteQueryId) deleteQueryId = extractScheduleDeleteQueryId(reexportText)
          if (queryId && updateQueryId && deleteQueryId) break
        }
      }
    }

    if (!bearer || !queryId) return null
    const config = { entryUrl, bearer, queryId, updateQueryId, deleteQueryId }
    writeCachedApi(config, session)
    return config
  }

  function buildXApiHeaders(bearer, ct0, doc) {
    return {
      authorization: bearer,
      'content-type': 'application/json',
      'x-csrf-token': ct0,
      'x-twitter-active-user': 'yes',
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-client-language': doc?.documentElement?.lang || 'en',
    }
  }

  async function fetchScheduledPosts({
    forceRediscover = false,
    fetchFn = fetch,
    doc = typeof document !== 'undefined' ? document : null,
    getScriptUrls = listLoadedXWebScripts,
    session = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  } = {}) {
    const ct0 = getCsrfToken(doc?.cookie)
    if (!ct0) return null

    const config = await discoverScheduledPostsApi({
      force: forceRediscover,
      fetchFn,
      getScriptUrls,
      session,
    })
    if (!config) return null

    const url = `https://api.x.com/graphql/${config.queryId}/scheduledPostsQuery?variables=%7B%7D`
    const res = await fetchFn(url, {
      credentials: 'include',
      signal: AbortSignal.timeout(10_000),
      headers: buildXApiHeaders(config.bearer, ct0, doc),
    })

    if (!res.ok) {
      if (!forceRediscover && (res.status === 400 || res.status === 401 || res.status === 404)) {
        writeCachedApi(null, session)
        return fetchScheduledPosts({ forceRediscover: true, fetchFn, doc, getScriptUrls, session })
      }
      throw new Error(`Scheduled posts request failed (${res.status})`)
    }

    const json = await res.json()
    return parseScheduledPosts(json)
  }

  async function updateScheduledPost({
    id,
    text,
    executeAt,
    richtextOptions = null,
    mediaIds = null,
    attachmentUrl = null,
    forceRediscover = false,
    fetchFn = fetch,
    doc = typeof document !== 'undefined' ? document : null,
    getScriptUrls = listLoadedXWebScripts,
    session = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  }) {
    const ct0 = getCsrfToken(doc?.cookie)
    if (!ct0) throw new Error('Sign in to X to update scheduled posts.')

    let config = await discoverScheduledPostsApi({
      force: forceRediscover,
      fetchFn,
      getScriptUrls,
      session,
    })
    if (!config?.updateQueryId && !forceRediscover) {
      writeCachedApi(null, session)
      config = await discoverScheduledPostsApi({ force: true, fetchFn, getScriptUrls, session })
    }
    if (!config?.updateQueryId) throw new Error('Could not find X scheduled post update endpoint.')

    const postTweetRequest = { status: text }
    if (richtextOptions?.richtext_tags?.length) postTweetRequest.richtext_options = richtextOptions
    if (Array.isArray(mediaIds) && mediaIds.length) postTweetRequest.media_ids = mediaIds
    if (attachmentUrl) postTweetRequest.attachment_url = attachmentUrl

    const url = `https://api.x.com/graphql/${config.updateQueryId}/scheduleTweetUpdateMutation`
    const res = await fetchFn(url, {
      method: 'POST',
      credentials: 'include',
      signal: AbortSignal.timeout(10_000),
      headers: buildXApiHeaders(config.bearer, ct0, doc),
      body: JSON.stringify({
        queryId: config.updateQueryId,
        variables: {
          scheduled_tweet_id: String(id),
          execute_at: Math.floor(executeAt / 1000),
          post_tweet_request: postTweetRequest,
        },
      }),
    })

    if (!res.ok) {
      if (!forceRediscover && (res.status === 400 || res.status === 401 || res.status === 404)) {
        writeCachedApi(null, session)
        return updateScheduledPost({
          id,
          text,
          executeAt,
          richtextOptions,
          mediaIds,
          attachmentUrl,
          forceRediscover: true,
          fetchFn,
          doc,
          getScriptUrls,
          session,
        })
      }
      throw new Error(`Could not update scheduled post (${res.status})`)
    }

    const json = await res.json()
    if (json?.data?.scheduledtweet_put !== 'Done') {
      throw new Error(json?.errors?.[0]?.message || 'Scheduled post was not updated.')
    }
    return true
  }

  async function deleteScheduledPost({
    id,
    forceRediscover = false,
    fetchFn = fetch,
    doc = typeof document !== 'undefined' ? document : null,
    getScriptUrls = listLoadedXWebScripts,
    session = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  }) {
    const ct0 = getCsrfToken(doc?.cookie)
    if (!ct0) throw new Error('Sign in to X to delete scheduled posts.')

    let config = await discoverScheduledPostsApi({
      force: forceRediscover,
      fetchFn,
      getScriptUrls,
      session,
    })
    if (!config?.deleteQueryId && !forceRediscover) {
      writeCachedApi(null, session)
      config = await discoverScheduledPostsApi({ force: true, fetchFn, getScriptUrls, session })
    }
    if (!config?.deleteQueryId) throw new Error('Could not find X scheduled post delete endpoint.')

    const url = `https://api.x.com/graphql/${config.deleteQueryId}/deleteScheduledTweetMutation`
    const res = await fetchFn(url, {
      method: 'POST',
      credentials: 'include',
      signal: AbortSignal.timeout(10_000),
      headers: buildXApiHeaders(config.bearer, ct0, doc),
      body: JSON.stringify({
        queryId: config.deleteQueryId,
        variables: { scheduled_tweet_id: String(id) },
      }),
    })

    if (!res.ok) {
      if (!forceRediscover && (res.status === 400 || res.status === 401 || res.status === 404)) {
        writeCachedApi(null, session)
        return deleteScheduledPost({ id, forceRediscover: true, fetchFn, doc, getScriptUrls, session })
      }
      throw new Error(`Could not delete scheduled post (${res.status})`)
    }

    const json = await res.json()
    if (json?.data?.scheduledtweet_delete !== 'Done') {
      throw new Error(json?.errors?.[0]?.message || 'Scheduled post was not deleted.')
    }
    return true
  }

  async function discoverNoteTweetQueryId({
    force = false,
    fetchFn = fetch,
    getScriptUrls = listLoadedXWebScripts,
    session = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  } = {}) {
    const urls = getScriptUrls()
    const entryUrl = urls.find(u => u.includes('entry-client')) || null
    if (!force) {
      if (cachedNoteTweetQid && (!entryUrl || cachedNoteTweetQid.entryUrl === entryUrl)) {
        return cachedNoteTweetQid.queryId
      }
      try {
        const raw = session?.getItem?.(NOTETWEET_QID_CACHE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed?.queryId && (!entryUrl || parsed.entryUrl === entryUrl)) {
            cachedNoteTweetQid = parsed
            return parsed.queryId
          }
        }
      } catch {}
    }
    if (!urls.length) return null

    const fetchText = async url => {
      try {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) })
        return res.ok ? await res.text() : ''
      } catch {
        return ''
      }
    }

    const results = await Promise.all(urls.map(async url => [url, await fetchText(url)]))
    let queryId = null
    const candidateImports = []

    for (const [url, text] of results) {
      queryId = extractNoteTweetQueryId(text)
      if (queryId) break
      if (text.includes('notetweet_create') || text.includes('weightedLength>280')) {
        for (const rel of extractReexportImports(text)) {
          candidateImports.push(new URL(rel, url).href)
        }
      }
    }

    if (!queryId && candidateImports.length) {
      const unique = [...new Set(candidateImports)].filter(u => !urls.includes(u))
      const extra = await Promise.all(unique.map(fetchText))
      for (const text of extra) {
        queryId = extractNoteTweetQueryId(text)
        if (queryId) break
      }
    }

    if (!queryId) return null
    cachedNoteTweetQid = { entryUrl, queryId }
    try {
      session?.setItem?.(NOTETWEET_QID_CACHE_KEY, JSON.stringify(cachedNoteTweetQid))
    } catch {}
    return queryId
  }

  const api = {
    compareSnowflakeDesc,
    mergePosts,
    collectProfilePosts,
    findAccountHandle,
    isLoggedOut,
    findComposerTextarea,
    findDialogComposerTextarea,
    findComposerOverlay,
    findPostButton,
    hasAttachmentsOrPoll,
    setTextareaValue,
    markComposerPath,
    clearComposerPath,
    isSubmissionEvent,
    getCsrfToken,
    extractBearerToken,
    extractScheduledQueryId,
    extractScheduleUpdateQueryId,
    extractScheduleDeleteQueryId,
    extractScheduledMutationOp,
    extractNoteTweetQueryId,
    extractScheduledChunkImport,
    parseScheduledPosts,
    scheduledPostsEqual,
    discoverScheduledPostsApi,
    discoverNoteTweetQueryId,
    fetchScheduledPosts,
    updateScheduledPost,
    deleteScheduledPost,
  }
  XW.xAdapter = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
