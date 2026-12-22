const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { isHome, isComposing, isBlocked, isProfile, scheduledPostPath, navigateSpa } = require('../src/routes.js')

const rootDir = path.resolve(__dirname, '..')

test('route matchers classify X paths accurately', () => {
  assert.equal(isHome('/'), true)
  assert.equal(isHome('/home'), true)
  assert.equal(isHome('/home/'), true)
  assert.equal(isHome('/home/following'), false)

  assert.equal(isComposing('/compose/post'), true)
  assert.equal(isComposing('/compose/tweet/'), true)
  assert.equal(isComposing('/home'), false)

  assert.equal(isBlocked('/explore'), true)
  assert.equal(isBlocked('/notifications/mentions'), true)
  assert.equal(isBlocked('/search'), true)
  assert.equal(isBlocked('/i/trends'), true)
  // Usernames starting with blocked words must not be blocked.
  assert.equal(isBlocked('/searcher'), false)
  assert.equal(isBlocked('/explore_world'), false)

  assert.equal(isProfile('/Rison', '/rison'), true)
  assert.equal(isProfile('/rison/status/1', '/rison'), false)

  assert.equal(scheduledPostPath('2135233294384140289'), '/compose/post?scheduled_tweet_id=2135233294384140289')
})

test('navigateSpa prefers live nav links, uses pushState+popstate for posts and query routes, and falls back for /i/chat', () => {
  let clicked = false
  const docWithNav = {
    querySelectorAll: () => [
      { pathname: '/alice', click: () => { clicked = true } },
      { pathname: '/compose/post', click: () => { throw new Error('should not click nav link when query params are present') } },
    ],
  }
  assert.equal(navigateSpa('/alice', { doc: docWithNav, win: {} }), true)
  assert.equal(clicked, true)

  const pushed = []
  const dispatched = []
  const fakeWin = {
    location: { pathname: '/home', search: '' },
    history: { pushState: (...args) => pushed.push(args) },
    PopStateEvent: class PopStateEvent { constructor(type) { this.type = type } },
    dispatchEvent: evt => dispatched.push(evt.type),
  }
  const emptyDoc = { querySelectorAll: () => [] }
  assert.equal(navigateSpa('/alice/status/123', { doc: emptyDoc, win: fakeWin }), true)
  assert.equal(navigateSpa('/compose/post?scheduled_tweet_id=99', { doc: docWithNav, win: fakeWin }), true)
  assert.deepEqual(pushed, [
    [null, '', '/alice/status/123'],
    [null, '', '/compose/post?scheduled_tweet_id=99'],
  ])
  assert.deepEqual(dispatched, ['popstate', 'popstate'])

  assert.equal(navigateSpa('/i/chat', { doc: emptyDoc, win: fakeWin }), false)
})

test('manifest.json and rules.json are valid and reference existing files', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'))
  const rules = JSON.parse(fs.readFileSync(path.join(rootDir, 'rules.json'), 'utf8'))

  assert.equal(manifest.manifest_version, 3)
  assert.ok(manifest.permissions.includes('declarativeNetRequestWithHostAccess'))
  for (const entry of manifest.content_scripts) {
    for (const script of entry.js || []) {
      assert.ok(fs.existsSync(path.join(rootDir, script)), `missing script ${script}`)
    }
  }
  for (let i = 0; i < 4; i++) {
    assert.ok(fs.existsSync(path.join(rootDir, `scenes/${i}.webp`)), `missing scenes/${i}.webp`)
  }

  const redirectRegex = new RegExp(rules[0].condition.regexFilter)
  assert.equal(redirectRegex.test('https://x.com/explore'), true)
  assert.equal(redirectRegex.test('https://x.com/notifications/mentions'), true)
  assert.equal(redirectRegex.test('https://x.com/search?q=test'), true)
  assert.equal(redirectRegex.test('https://x.com/i/trends'), true)
  assert.equal(redirectRegex.test('https://x.com/searcher'), false)
  assert.equal(redirectRegex.test('https://x.com/home'), false)

  const blockRegex = new RegExp(rules[1].condition.regexFilter)
  assert.equal(blockRegex.test('https://x.com/i/api/graphql/abc123/HomeTimeline?variables={}'), true)
  assert.equal(blockRegex.test('https://x.com/i/api/graphql/abc123/HomeLatestTimeline'), true)
  assert.equal(blockRegex.test('https://x.com/i/api/graphql/abc123/ExplorePage?variables={}'), true)
  assert.equal(blockRegex.test('https://x.com/i/api/graphql/abc123/UserTweets?variables={}'), false)
  assert.equal(blockRegex.test('https://x.com/i/api/graphql/abc123/CreateTweet'), false)
  assert.equal(blockRegex.test('https://x.com/i/api/graphql/abc123/CreateScheduledTweet'), false)

  const apiSidebarRegex = new RegExp(rules[2].condition.regexFilter)
  assert.equal(apiSidebarRegex.test('https://api.x.com/graphql/abc123/exploreSidebarQuery?variables={}'), true)
  assert.equal(apiSidebarRegex.test('https://api.x.com/graphql/abc123/newsSidebarQuery?variables={}'), true)
  assert.equal(apiSidebarRegex.test('https://api.x.com/graphql/abc123/whoToFollowListQuery?variables={}'), true)
  assert.equal(apiSidebarRegex.test('https://api.x.com/graphql/abc123/sportsRailScoresFollowsQuery?variables={}'), true)
  assert.equal(apiSidebarRegex.test('https://api.x.com/graphql/abc123/AudienceMenuCommunitiesQuery?variables={}'), false)
  assert.equal(apiSidebarRegex.test('https://api.x.com/graphql/abc123/CreateTweet'), false)
})
