const test = require('node:test')
const assert = require('node:assert/strict')
const {
  STATE_EVENT,
  SENT_EVENT,
  parseGraphqlOperation,
  transformGraphqlPayload,
  aliasNoteTweetResponse,
  installFetchHook,
} = require('../src/page-hook.js')

const sampleRt = {
  richtext_tags: [{ from_index: 0, to_index: 5, richtext_types: ['Bold'] }],
}

test('parseGraphqlOperation recognizes api.x.com and /i/api/graphql URLs', () => {
  assert.equal(
    parseGraphqlOperation('https://api.x.com/graphql/Ib_iQykPoGrDr6-OjWYp4A/CreateTweet').opName,
    'CreateTweet'
  )
  assert.equal(
    parseGraphqlOperation('https://x.com/i/api/graphql/abc123/createTweetNoteTweetMutation').opName,
    'createTweetNoteTweetMutation'
  )
  assert.equal(parseGraphqlOperation('https://api.x.com/1.1/hashflags.json'), null)
})

test('transformGraphqlPayload rewrites CreateTweet to createTweetNoteTweetMutation and injects richtext_options', () => {
  const op = parseGraphqlOperation('https://api.x.com/graphql/OLD_CREATE_ID/CreateTweet')
  const body = JSON.stringify({
    queryId: 'OLD_CREATE_ID',
    variables: { tweet_text: 'Hello world', isEdit: false },
  })

  const out = transformGraphqlPayload(op, body, {
    text: 'Hello world',
    richtextOptions: sampleRt,
    noteTweetQueryId: 'NOTE_TWEET_QID_999',
  })

  assert.equal(out.rewroteFromCreateTweet, true)
  assert.equal(out.url, 'https://api.x.com/graphql/NOTE_TWEET_QID_999/createTweetNoteTweetMutation')
  const parsed = JSON.parse(out.body)
  assert.equal(parsed.queryId, 'NOTE_TWEET_QID_999')
  assert.deepEqual(parsed.variables.richtext_options, sampleRt)
  assert.equal(parsed.variables.tweet_text, 'Hello world')

  // Mismatched text must not attach stale formatting
  assert.equal(
    transformGraphqlPayload(op, body, {
      text: 'Different tweet',
      richtextOptions: sampleRt,
      noteTweetQueryId: 'NOTE_TWEET_QID_999',
    }),
    null
  )
})

test('transformGraphqlPayload injects richtext_options into NoteTweet and scheduled tweet mutations', () => {
  const noteOp = parseGraphqlOperation('https://api.x.com/graphql/NOTE_ID/createTweetNoteTweetMutation')
  const noteBody = JSON.stringify({ queryId: 'NOTE_ID', variables: { tweet_text: 'Hello long post' } })
  const noteOut = transformGraphqlPayload(noteOp, noteBody, {
    text: 'Hello long post',
    richtextOptions: sampleRt,
    noteTweetQueryId: 'NOTE_ID',
  })
  assert.equal(noteOut.rewroteFromCreateTweet, false)
  assert.deepEqual(JSON.parse(noteOut.body).variables.richtext_options, sampleRt)

  const schedOp = parseGraphqlOperation('https://api.x.com/graphql/SCHED_ID/scheduleTweetCreateMutation')
  const schedBody = JSON.stringify({
    queryId: 'SCHED_ID',
    variables: { execute_at: 1797946680, post_tweet_request: { status: 'Hello scheduled' } },
  })
  const schedOut = transformGraphqlPayload(schedOp, schedBody, {
    text: 'Hello scheduled',
    richtextOptions: sampleRt,
    noteTweetQueryId: 'NOTE_ID',
  })
  assert.equal(schedOut.rewroteFromCreateTweet, false)
  assert.deepEqual(JSON.parse(schedOut.body).variables.post_tweet_request.richtext_options, sampleRt)
})

test('aliasNoteTweetResponse maps notetweet_create to create_tweet for Relay compatibility', () => {
  const input = { data: { notetweet_create: { tweet_results: { rest_id: '123' } } } }
  const aliased = aliasNoteTweetResponse(input)
  assert.deepEqual(aliased.data.create_tweet, { tweet_results: { rest_id: '123' } })
  assert.deepEqual(aliased.data.notetweet_create, { tweet_results: { rest_id: '123' } })
})

test('installFetchHook intercepts CreateTweet end-to-end and emits sent event', async () => {
  const listeners = new Map()
  const dispatched = []
  const fakeDoc = {
    addEventListener(name, fn) { listeners.set(name, fn) },
    dispatchEvent(evt) { dispatched.push(evt.type) },
  }

  const calls = []
  const fakeWin = {
    fetch: async (url, init) => {
      calls.push({ url, body: init?.body })
      return new Response(JSON.stringify({ data: { notetweet_create: { tweet_results: { rest_id: '777' } } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  }

  installFetchHook(fakeWin, fakeDoc)
  listeners.get(STATE_EVENT)({
    detail: JSON.stringify({
      text: 'Bold hello',
      richtextOptions: sampleRt,
      noteTweetQueryId: 'NOTE_QID_12345678',
    }),
  })

  const res = await fakeWin.fetch('https://api.x.com/graphql/CREATE_ID/CreateTweet', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ queryId: 'CREATE_ID', variables: { tweet_text: 'Bold hello' } }),
  })
  const json = await res.json()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.x.com/graphql/NOTE_QID_12345678/createTweetNoteTweetMutation')
  assert.deepEqual(JSON.parse(calls[0].body).variables.richtext_options, sampleRt)
  assert.equal(json.data.create_tweet.tweet_results.rest_id, '777')
  assert.deepEqual(dispatched, [SENT_EVENT])
})

test('installFetchHook leaves win.fetch unpatched unless richtext is active and restores it after clearing or sending', async () => {
  const listeners = new Map()
  const fakeDoc = {
    addEventListener(name, fn) { listeners.set(name, fn) },
    dispatchEvent() {},
  }

  let lastPromise = null
  const origFetch = url => {
    if (url.includes('HomeTimeline')) {
      lastPromise = Promise.reject(new TypeError('Failed to fetch'))
    } else {
      lastPromise = Promise.resolve(new Response('{"data":{}}', { status: 200 }))
    }
    return lastPromise
  }
  const fakeWin = { fetch: origFetch }

  installFetchHook(fakeWin, fakeDoc)
  // Native fetch stays completely untouched when no richtext formatting is active.
  assert.equal(fakeWin.fetch, origFetch)

  // Enabling richtext patches win.fetch; passthrough calls still return the exact underlying Promise.
  listeners.get(STATE_EVENT)({
    detail: JSON.stringify({
      text: 'Bold hello',
      richtextOptions: sampleRt,
      noteTweetQueryId: 'NOTE_QID_12345678',
    }),
  })
  assert.notEqual(fakeWin.fetch, origFetch)

  const blockedPromise = fakeWin.fetch('https://x.com/i/api/graphql/QID/HomeTimeline')
  assert.equal(blockedPromise, lastPromise)
  await assert.rejects(blockedPromise, /Failed to fetch/)

  // Clearing richtext restores native win.fetch immediately.
  listeners.get(STATE_EVENT)({
    detail: JSON.stringify({ text: 'Plain text', richtextOptions: null }),
  })
  assert.equal(fakeWin.fetch, origFetch)
})
