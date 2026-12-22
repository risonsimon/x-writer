(() => {
  const STATE_EVENT = 'xw:richtext-state'
  const SENT_EVENT = 'xw:richtext-sent'

  const TARGET_OPS = new Set([
    'CreateTweet',
    'createTweetNoteTweetMutation',
    'scheduleTweetCreateMutation',
    'scheduleTweetUpdateMutation',
  ])

  const state = {
    text: '',
    richtextOptions: null,
    noteTweetQueryId: null,
  }

  function parseGraphqlOperation(urlString) {
    try {
      const url = new URL(urlString, typeof location !== 'undefined' ? location.origin : 'https://x.com')
      const match = /^(\/(?:i\/api\/)?graphql\/)([^/]+)\/([^/?#]+)/.exec(url.pathname)
      if (!match) return null
      return { url, prefix: match[1], queryId: match[2], opName: match[3] }
    } catch {
      return null
    }
  }

  function transformGraphqlPayload(opInfo, bodyText, currentState) {
    if (!opInfo || !TARGET_OPS.has(opInfo.opName)) return null
    const rt = currentState?.richtextOptions
    if (!rt?.richtext_tags?.length) return null
    if (typeof bodyText !== 'string' || !bodyText) return null

    let parsed
    try {
      parsed = JSON.parse(bodyText)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object' || !parsed.variables || typeof parsed.variables !== 'object') {
      return null
    }

    const expectedText = currentState.text

    if (opInfo.opName === 'createTweetNoteTweetMutation') {
      if (parsed.variables.tweet_text !== expectedText) return null
      parsed.variables = { ...parsed.variables, richtext_options: rt }
      return {
        url: opInfo.url.href,
        body: JSON.stringify(parsed),
        rewroteFromCreateTweet: false,
      }
    }

    if (opInfo.opName === 'CreateTweet') {
      if (parsed.variables.tweet_text !== expectedText) return null
      if (!currentState.noteTweetQueryId) return null
      const nextUrl = new URL(opInfo.url.href)
      nextUrl.pathname = opInfo.prefix + currentState.noteTweetQueryId + '/createTweetNoteTweetMutation'
      parsed.queryId = currentState.noteTweetQueryId
      parsed.variables = { ...parsed.variables, richtext_options: rt }
      return {
        url: nextUrl.href,
        body: JSON.stringify(parsed),
        rewroteFromCreateTweet: true,
      }
    }

    if (opInfo.opName === 'scheduleTweetCreateMutation' || opInfo.opName === 'scheduleTweetUpdateMutation') {
      const req = parsed.variables.post_tweet_request
      if (!req || typeof req !== 'object' || req.status !== expectedText) return null
      parsed.variables = {
        ...parsed.variables,
        post_tweet_request: { ...req, richtext_options: rt },
      }
      return {
        url: opInfo.url.href,
        body: JSON.stringify(parsed),
        rewroteFromCreateTweet: false,
      }
    }

    return null
  }

  function aliasNoteTweetResponse(json) {
    if (!json || typeof json !== 'object' || !json.data || typeof json.data !== 'object') return json
    if (json.data.notetweet_create && !json.data.create_tweet) {
      return {
        ...json,
        data: {
          ...json.data,
          create_tweet: json.data.notetweet_create,
        },
      }
    }
    return json
  }

  function installFetchHook(win = globalThis, doc = typeof document !== 'undefined' ? document : null) {
    if (!win || typeof win.fetch !== 'function' || win.__xwRichtextHooked) return
    win.__xwRichtextHooked = true

    const origFetch = win.fetch

    function setFetchHooked(active) {
      if (active) {
        if (win.fetch !== xwFetch) win.fetch = xwFetch
      } else if (win.fetch === xwFetch) {
        win.fetch = origFetch
      }
    }

    function passThrough(args) {
      const promise = Reflect.apply(origFetch, win, args)
      // Mark the direct Promise handled without altering its rejection for callers,
      // so fire-and-forget page fetches blocked by DNR/adblockers are not reported here.
      if (promise && typeof promise.catch === 'function') promise.catch(() => {})
      return promise
    }

    async function fetchWithRichtext(input, init, isRequest, opInfo) {
      let bodyText = null
      if (typeof init?.body === 'string') {
        bodyText = init.body
      } else if (isRequest && init?.body === undefined) {
        try {
          bodyText = await input.clone().text()
        } catch {}
      }

      const transformed = transformGraphqlPayload(opInfo, bodyText, state)
      if (!transformed) {
        return passThrough(init === undefined ? [input] : [input, init])
      }

      const nextInit = isRequest
        ? {
            method: input.method,
            headers: new Headers(init?.headers || input.headers),
            credentials: init?.credentials ?? input.credentials,
            mode: init?.mode ?? input.mode,
            cache: init?.cache ?? input.cache,
            redirect: init?.redirect ?? input.redirect,
            referrer: init?.referrer ?? input.referrer,
            signal: init?.signal ?? input.signal,
            body: transformed.body,
          }
        : { ...init, body: transformed.body }

      const response = await Reflect.apply(origFetch, win, [transformed.url, nextInit])

      if (response.ok) {
        state.richtextOptions = null
        setFetchHooked(false)
        if (doc) {
          doc.dispatchEvent(new CustomEvent(SENT_EVENT, { detail: JSON.stringify({ op: opInfo.opName }) }))
        }
      }

      if (transformed.rewroteFromCreateTweet) {
        try {
          const json = await response.clone().json()
          const aliased = aliasNoteTweetResponse(json)
          if (aliased !== json) {
            const headers = new Headers(response.headers)
            headers.delete('content-length')
            return new Response(JSON.stringify(aliased), {
              status: response.status,
              statusText: response.statusText,
              headers,
            })
          }
        } catch {}
      }

      return response
    }

    // Only attached to win.fetch while richtext formatting is active so normal page
    // fetches (including DNR-blocked feed/sidebar requests) invoke native fetch directly.
    function xwFetch(input, init) {
      if (!state.richtextOptions?.richtext_tags?.length) {
        setFetchHooked(false)
        return passThrough(arguments)
      }

      const isRequest = typeof Request !== 'undefined' && input instanceof Request
      const rawUrl = isRequest ? input.url : String(input)
      const method = (init?.method || (isRequest ? input.method : 'GET')).toUpperCase()
      if (method !== 'POST' || !rawUrl.includes('/graphql/')) {
        return passThrough(arguments)
      }

      const opInfo = parseGraphqlOperation(rawUrl)
      if (!opInfo || !TARGET_OPS.has(opInfo.opName)) {
        return passThrough(arguments)
      }

      return fetchWithRichtext(input, init, isRequest, opInfo)
    }

    if (doc) {
      doc.addEventListener(STATE_EVENT, event => {
        try {
          const detail = typeof event.detail === 'string' ? JSON.parse(event.detail) : event.detail
          if (!detail || typeof detail !== 'object') return
          state.text = typeof detail.text === 'string' ? detail.text : ''
          state.richtextOptions = detail.richtextOptions?.richtext_tags?.length ? detail.richtextOptions : null
          if (detail.noteTweetQueryId) state.noteTweetQueryId = detail.noteTweetQueryId
          setFetchHooked(Boolean(state.richtextOptions))
        } catch {}
      })
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      STATE_EVENT,
      SENT_EVENT,
      parseGraphqlOperation,
      transformGraphqlPayload,
      aliasNoteTweetResponse,
      installFetchHook,
    }
  } else {
    installFetchHook()
  }
})()
