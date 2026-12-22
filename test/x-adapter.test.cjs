const test = require('node:test')
const assert = require('node:assert/strict')
const {
  compareSnowflakeDesc,
  mergePosts,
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
  discoverNoteTweetQueryId,
  fetchScheduledPosts,
  updateScheduledPost,
  deleteScheduledPost,
} = require('../src/x-adapter.js')

test('compareSnowflakeDesc sorts numerically by BigInt rather than lexicographically', () => {
  const posts = [
    { url: '/u/status/999999999999999999', text: 'older 18-digit' },
    { url: '/u/status/1900000000000000001', text: 'newer 19-digit' },
    { url: '/u/status/1900000000000000002', text: 'newest 19-digit' },
  ]
  posts.sort(compareSnowflakeDesc)
  assert.deepEqual(posts.map(p => p.text), [
    'newest 19-digit',
    'newer 19-digit',
    'older 18-digit',
  ])
})

test('mergePosts deduplicates, caps at limit, and detects no-op updates', () => {
  const existing = [{ url: '/u/status/200', text: 'second' }]
  const first = mergePosts(existing, [
    { url: '/u/status/200', text: 'second' },
    { url: '/u/status/300', text: 'third' },
  ], 2)
  assert.equal(first.changed, true)
  assert.deepEqual(first.posts.map(p => p.url), ['/u/status/300', '/u/status/200'])

  const same = mergePosts(first.posts, [{ url: '/u/status/200', text: 'second' }], 2)
  assert.equal(same.changed, false)
})

test('isSubmissionEvent catches both post button clicks and Cmd/Ctrl+Enter inside form', () => {
  const insideNode = { closest: sel => (sel === '[xw-post]' ? {} : null) }
  const plainNode = { closest: () => null }
  const form = { contains: target => target === insideNode || target === plainNode }

  // Button click
  assert.equal(isSubmissionEvent({ type: 'click', isTrusted: true, target: insideNode }, form), true)
  assert.equal(isSubmissionEvent({ type: 'click', isTrusted: false, target: insideNode }, form), false)
  assert.equal(isSubmissionEvent({ type: 'click', isTrusted: true, target: plainNode }, form), false)

  // Cmd+Enter and Ctrl+Enter keyboard submissions
  assert.equal(isSubmissionEvent({ type: 'keydown', isTrusted: true, metaKey: true, key: 'Enter', target: plainNode }, form), true)
  assert.equal(isSubmissionEvent({ type: 'keydown', isTrusted: true, ctrlKey: true, key: 'Enter', target: plainNode }, form), true)
  assert.equal(isSubmissionEvent({ type: 'keydown', isTrusted: true, key: 'Enter', target: plainNode }, form), false)
  assert.equal(isSubmissionEvent({ type: 'keydown', isTrusted: true, metaKey: true, key: 'Enter', target: {} }, form), false)
})

test('parseScheduledPosts filters terminal states, normalizes timestamps, and sorts soonest first', () => {
  const payload = {
    data: {
      viewer_v2: {
        scheduled_tweet_list: [
          {
            rest_id: '200',
            scheduling_info: { execute_at: 1797950000000, state: 'Scheduled' },
            tweet_create_request: { status: '  Second post  ' },
          },
          {
            rest_id: '100',
            scheduling_info: { execute_at: 1797946680, state: 'Scheduled' },
            tweet_create_request: { status: '' },
            media_entities_results: [{ result: {} }],
          },
          {
            rest_id: '300',
            scheduling_info: { execute_at: 1797940000000, state: 'Completed' },
            tweet_create_request: { status: 'Already published' },
          },
          {
            rest_id: '400',
            scheduling_info: { execute_at: 1797955000000, state: 'Failed' },
            tweet_create_request: { status: 'Failed post' },
          },
        ],
      },
    },
  }

  const parsed = parseScheduledPosts(payload)
  assert.deepEqual(parsed, [
    { id: '100', text: '', executeAt: 1797946680000, state: 'Scheduled', hasMedia: true },
    { id: '200', text: 'Second post', executeAt: 1797950000000, state: 'Scheduled', hasMedia: false },
    { id: '400', text: 'Failed post', executeAt: 1797955000000, state: 'Failed', hasMedia: false },
  ])
  assert.equal(scheduledPostsEqual(parsed, parsed.map(x => ({ ...x }))), true)
  assert.equal(scheduledPostsEqual(parsed, parsed.slice(1)), false)
})

test('extractors and fetchScheduledPosts discover query config and handle stale queryId retry', async () => {
  const fakeBearer = 'AAAAA' + 'x'.repeat(70)
  assert.equal(getCsrfToken('foo=1; ct0=abc123def; bar=2'), 'abc123def')
  assert.equal(extractBearerToken(`const tok="${fakeBearer}"`), 'Bearer ' + fakeBearer)
  assert.equal(
    extractScheduledQueryId('params:{id:`NKmg5DsPK8mHWMXewKVMEQ`,metadata:{},name:`scheduledPostsQuery`,operationKind:`query`}'),
    'NKmg5DsPK8mHWMXewKVMEQ'
  )
  assert.equal(
    extractScheduledChunkImport('P=hn(()=>pe(()=>import(`./c76159f3d47da.js`),deps),`ScheduledPosts`,{name:`composer-scheduled-posts`})'),
    './c76159f3d47da.js'
  )

  const files = {
    'https://abs.twimg.com/x-web/x-web/assets/startup-1.js': `const b="${fakeBearer}"`,
    'https://abs.twimg.com/x-web/x-web/assets/composer-1.js': 'import(`./sched-entry.js`),`ScheduledPosts`,{name:`composer-scheduled-posts`}',
    'https://abs.twimg.com/x-web/x-web/assets/sched-entry.js': 'import"./startup-vendor-1.js";import{t}from"./sched-impl.js";',
    'https://abs.twimg.com/x-web/x-web/assets/sched-impl.js': 'params:{id:`NEW_QUERY_ID_12345678`,metadata:{},name:`scheduledPostsQuery`,operationKind:`query`}',
  }

  const sessionMap = new Map([
    ['xw:sched-api', JSON.stringify({ entryUrl: null, bearer: 'Bearer ' + fakeBearer, queryId: 'STALE_QUERY_ID_000000' })],
  ])
  const session = {
    getItem: k => sessionMap.get(k) ?? null,
    setItem: (k, v) => sessionMap.set(k, v),
    removeItem: k => sessionMap.delete(k),
  }

  const calls = []
  const fetchFn = async (url, init) => {
    calls.push({ url, headers: init?.headers })
    if (url in files) return { ok: true, status: 200, text: async () => files[url] }
    if (url.includes('STALE_QUERY_ID_000000')) return { ok: false, status: 404 }
    if (url.includes('NEW_QUERY_ID_12345678')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            viewer_v2: {
              scheduled_tweet_list: [
                {
                  rest_id: '555',
                  scheduling_info: { execute_at: 1797946680000, state: 'Scheduled' },
                  tweet_create_request: { status: 'Hello future' },
                },
              ],
            },
          },
        }),
      }
    }
    return { ok: false, status: 500 }
  }

  const items = await fetchScheduledPosts({
    fetchFn,
    doc: { cookie: 'ct0=csrf-xyz', documentElement: { lang: 'en' } },
    getScriptUrls: () => [
      'https://abs.twimg.com/x-web/x-web/assets/startup-1.js',
      'https://abs.twimg.com/x-web/x-web/assets/composer-1.js',
    ],
    session,
  })

  assert.deepEqual(items, [
    { id: '555', text: 'Hello future', executeAt: 1797946680000, state: 'Scheduled', hasMedia: false },
  ])
  assert.ok(calls.some(c => c.url.includes('STALE_QUERY_ID_000000')))
  assert.ok(calls.some(c => c.url.includes('NEW_QUERY_ID_12345678') && c.headers['x-csrf-token'] === 'csrf-xyz'))
})

test('discoverNoteTweetQueryId extracts createTweetNoteTweetMutation ID from loaded or imported chunks', async () => {
  assert.equal(
    extractNoteTweetQueryId('params:{id:`Kcy0RUYVd8U_3PFqS_6xQQ`,metadata:{},name:`createTweetNoteTweetMutation`,operationKind:`mutation`}'),
    'Kcy0RUYVd8U_3PFqS_6xQQ'
  )

  const files = {
    'https://abs.twimg.com/x-web/x-web/assets/composer.js': 'import{o}from"./mutations.js";weightedLength>280&&notetweet_create',
    'https://abs.twimg.com/x-web/x-web/assets/mutations.js': 'params:{id:`Kcy0RUYVd8U_3PFqS_6xQQ`,metadata:{},name:`createTweetNoteTweetMutation`,operationKind:`mutation`}',
  }
  const qid = await discoverNoteTweetQueryId({
    force: true,
    fetchFn: async url => ({ ok: url in files, text: async () => files[url] || '' }),
    getScriptUrls: () => ['https://abs.twimg.com/x-web/x-web/assets/composer.js'],
    session: null,
  })
  assert.equal(qid, 'Kcy0RUYVd8U_3PFqS_6xQQ')
})

test('parseScheduledPosts preserves richtext spans and update/delete mutations send expected payloads', async () => {
  const payload = {
    data: {
      viewer_v2: {
        scheduled_tweet_list: [
          {
            rest_id: '888',
            scheduling_info: { execute_at: 1797946680000, state: 'Scheduled' },
            tweet_create_request: {
              status: 'Bold hello world',
              richtext_options: {
                richtext_tags: [{ from_index: 0, to_index: 4, richtext_types: ['Bold'] }],
              },
              media_ids: ['m1'],
            },
          },
        ],
      },
    },
  }
  const parsed = parseScheduledPosts(payload)
  assert.deepEqual(parsed, [
    {
      id: '888',
      text: 'Bold hello world',
      executeAt: 1797946680000,
      state: 'Scheduled',
      hasMedia: true,
      spans: [{ start: 0, end: 4, bold: true, italic: false }],
      mediaIds: ['m1'],
    },
  ])

  const fakeBearer = 'AAAAA' + 'z'.repeat(70)
  const files = {
    'https://abs.twimg.com/x-web/x-web/assets/startup-2.js': `const b="${fakeBearer}"`,
    'https://abs.twimg.com/x-web/x-web/assets/sched-2.js':
      'params:{id:`QUERY_SCHED_1234567`,metadata:{},name:`scheduledPostsQuery`,operationKind:`query`},' +
      'params:{id:`UPDATE_SCHED_123456`,metadata:{},name:`scheduleTweetUpdateMutation`,operationKind:`mutation`},' +
      'params:{id:`DELETE_SCHED_123456`,metadata:{},name:`deleteScheduledTweetMutation`,operationKind:`mutation`}',
  }
  assert.equal(extractScheduleUpdateQueryId(files['https://abs.twimg.com/x-web/x-web/assets/sched-2.js']), 'UPDATE_SCHED_123456')
  assert.equal(extractScheduleDeleteQueryId(files['https://abs.twimg.com/x-web/x-web/assets/sched-2.js']), 'DELETE_SCHED_123456')

  const calls = []
  const fetchFn = async (url, init) => {
    if (url in files) return { ok: true, status: 200, text: async () => files[url] }
    calls.push({ url, method: init?.method, body: JSON.parse(init?.body || '{}') })
    if (url.includes('scheduleTweetUpdateMutation')) {
      return { ok: true, status: 200, json: async () => ({ data: { scheduledtweet_put: 'Done' } }) }
    }
    if (url.includes('deleteScheduledTweetMutation')) {
      return { ok: true, status: 200, json: async () => ({ data: { scheduledtweet_delete: 'Done' } }) }
    }
    return { ok: false, status: 500 }
  }

  const doc = { cookie: 'ct0=tok123', documentElement: { lang: 'en' } }
  const getScriptUrls = () => Object.keys(files)

  await updateScheduledPost({
    id: '888',
    text: 'Bold hello updated',
    executeAt: 1797950000000,
    richtextOptions: { richtext_tags: [{ from_index: 0, to_index: 4, richtext_types: ['Bold'] }] },
    mediaIds: ['m1'],
    forceRediscover: true,
    fetchFn,
    doc,
    getScriptUrls,
    session: null,
  })

  await deleteScheduledPost({
    id: '888',
    fetchFn,
    doc,
    getScriptUrls,
    session: null,
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://api.x.com/graphql/UPDATE_SCHED_123456/scheduleTweetUpdateMutation')
  assert.deepEqual(calls[0].body.variables, {
    scheduled_tweet_id: '888',
    execute_at: 1797950000,
    post_tweet_request: {
      status: 'Bold hello updated',
      richtext_options: { richtext_tags: [{ from_index: 0, to_index: 4, richtext_types: ['Bold'] }] },
      media_ids: ['m1'],
    },
  })
  assert.equal(calls[1].url, 'https://api.x.com/graphql/DELETE_SCHED_123456/deleteScheduledTweetMutation')
  assert.deepEqual(calls[1].body.variables, { scheduled_tweet_id: '888' })
})

test('extractScheduledMutationOp matches native scheduled tweet GraphQL mutation URLs only', () => {
  assert.equal(
    extractScheduledMutationOp('https://api.x.com/graphql/abc123/deleteScheduledTweetMutation'),
    'deleteScheduledTweetMutation'
  )
  assert.equal(
    extractScheduledMutationOp('https://api.x.com/graphql/abc123/scheduleTweetCreateMutation?foo=1'),
    'scheduleTweetCreateMutation'
  )
  assert.equal(
    extractScheduledMutationOp('https://x.com/i/api/graphql/abc123/DeleteScheduledTweet'),
    'DeleteScheduledTweet'
  )
  assert.equal(
    extractScheduledMutationOp('https://api.x.com/graphql/abc123/scheduledPostsQuery?variables=%7B%7D'),
    null
  )
  assert.equal(extractScheduledMutationOp('https://api.x.com/1.1/jot/client_event.json'), null)
})
