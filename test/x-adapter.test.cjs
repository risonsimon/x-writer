const test = require('node:test')
const assert = require('node:assert/strict')
const { compareSnowflakeDesc, mergePosts, isSubmissionEvent } = require('../src/x-adapter.js')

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
