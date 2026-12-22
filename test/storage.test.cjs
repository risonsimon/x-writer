const test = require('node:test')
const assert = require('node:assert/strict')
const { createStore } = require('../src/storage.js')
const { nextSlot } = require('../src/schedule.js')

function makeMemoryStorage(initial = {}) {
  const data = { ...initial }
  let getCalls = 0
  const listeners = []

  const emit = changes => {
    for (const fn of listeners) fn(changes)
  }

  return {
    data,
    get getCalls() { return getCalls },
    onChanged(fn) { listeners.push(fn) },
    async get(key) {
      getCalls += 1
      if (key === null) return { ...data }
      return { [key]: data[key] }
    },
    async set(patch) {
      const changes = {}
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = { oldValue: data[k], newValue: v }
        data[k] = v
      }
      emit(changes)
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys]
      const changes = {}
      for (const k of list) {
        if (k in data) {
          changes[k] = { oldValue: data[k] }
          delete data[k]
        }
      }
      emit(changes)
    },
  }
}

test('loadAccount hydrates existing keys and prunes expired slots without triggering double refresh', async () => {
  const nowMs = 1_000_000
  const area = makeMemoryStorage({
    '/alice:times': ['09:00', '17:00'],
    '/alice:slot:900000': true,
    '/alice:slot:1200000': true,
    '/alice:draft:d1': { id: 'd1', text: 'older', time: 100 },
    '/alice:draft:d2': { id: 'd2', text: 'newer', time: 200 },
    '/alice:posts': [{ url: '/alice/status/10', text: 'hi' }],
    '/alice:scheduled': [{ id: '99', text: 'later', executeAt: 1_500_000, state: 'Scheduled', hasMedia: false }],
    '/bob:times': ['08:00'],
  })

  const store = createStore(area, { now: () => nowMs })
  const changeEvents = []
  area.onChanged(changes => changeEvents.push(store.applyChanges(changes)))

  const state = await store.loadAccount('/alice')
  assert.equal(area.getCalls, 1)
  assert.equal(state.loadedAccount, '/alice')
  assert.deepEqual(state.times, ['09:00', '17:00'])
  assert.deepEqual(state.used, [1_200_000])
  assert.deepEqual(state.drafts.map(d => d.id), ['d2', 'd1'])
  assert.deepEqual(state.posts, [{ url: '/alice/status/10', text: 'hi' }])
  assert.deepEqual(state.scheduled, [{ id: '99', text: 'later', executeAt: 1_500_000, state: 'Scheduled', hasMedia: false }])
  assert.equal('/alice:slot:900000' in area.data, false)
  // Expired slot removal must not trigger a redundant queueChanged re-render.
  assert.deepEqual(changeEvents, [{ queueChanged: false, draftsChanged: false, postsChanged: false, scheduledChanged: false }])
})

test('applyChanges patches incrementally with zero extra storage.get calls', async () => {
  const nowMs = 1_000_000
  const area = makeMemoryStorage({ '/alice:times': ['09:00'] })
  const store = createStore(area, { now: () => nowMs })
  await store.loadAccount('/alice')
  assert.equal(area.getCalls, 1)

  const seen = []
  area.onChanged(changes => seen.push(store.applyChanges(changes)))

  await store.saveDraft('d1', 'hello world', [{ start: 0, end: 5, bold: true, italic: false }])
  await store.addTime('14:30')
  await store.reserveSlot('/alice', 1_500_000)
  await store.saveScheduled([{ id: '1', text: 'queued', executeAt: 2_000_000, state: 'Scheduled', hasMedia: false }])
  // Unrelated account write should be ignored completely.
  await area.set({ '/bob:times': ['11:00'] })

  assert.equal(area.getCalls, 1, 'no additional storage.get(null) calls on updates')
  assert.deepEqual(seen, [
    { queueChanged: false, draftsChanged: true, postsChanged: false, scheduledChanged: false },
    { queueChanged: true, draftsChanged: false, postsChanged: false, scheduledChanged: false },
    { queueChanged: true, draftsChanged: false, postsChanged: false, scheduledChanged: false },
    { queueChanged: false, draftsChanged: false, postsChanged: false, scheduledChanged: true },
    { queueChanged: false, draftsChanged: false, postsChanged: false, scheduledChanged: false },
  ])
  assert.deepEqual(store.snapshot().times, ['09:00', '14:30'])
  assert.equal(store.isSlotReserved(1_500_000), true)
  assert.equal(store.snapshot().drafts[0].text, 'hello world')
  assert.deepEqual(store.snapshot().drafts[0].spans, [{ start: 0, end: 5, bold: true, italic: false }])
  assert.equal(store.snapshot().scheduled[0].id, '1')
})

test('deleting a scheduled post releases its reserved slot so nextSlot reuses the first slot', async () => {
  const baseNow = new Date(2026, 11, 22, 9, 0)
  const slot1Base = new Date(2026, 11, 22, 10, 0)
  const slot1Jittered = +new Date(2026, 11, 22, 10, 1)
  const slot2Base = new Date(2026, 11, 22, 14, 0)

  const area = makeMemoryStorage({ '/alice:times': ['10:00', '14:00'] })
  const store = createStore(area, { now: () => +baseNow })
  area.onChanged(changes => store.applyChanges(changes))
  await store.loadAccount('/alice')

  // Queue first post at 10:01 -> nextSlot moves to 14:00.
  await store.reserveSlot('/alice', slot1Jittered)
  await store.saveScheduled([
    { id: 's1', text: 'first post', executeAt: slot1Jittered, state: 'Scheduled', hasMedia: false },
  ])
  assert.equal(+nextSlot(store.snapshot().times, store.getOccupiedSlots(), baseNow), +slot2Base)
  assert.deepEqual(store.getPendingSlots(), [])

  // Delete that scheduled post -> slot 1 is released and nextSlot returns to 10:00.
  await store.saveScheduled([])
  const released = await store.releaseMatchingSlots(slot1Jittered, { keepScheduled: [] })
  assert.deepEqual(released, [slot1Jittered])
  assert.deepEqual(store.snapshot().used, [])
  assert.equal(('/alice:slot:' + slot1Jittered) in area.data, false)
  assert.equal(+nextSlot(store.snapshot().times, store.getOccupiedSlots(), baseNow), +slot1Base)
})

test('releaseMatchingSlots keeps the slot when another active post still shares that minute', async () => {
  const nowMs = 1_000_000
  const stamp = 2_000_000
  const area = makeMemoryStorage({ '/alice:times': ['10:00'] })
  const store = createStore(area, { now: () => nowMs })
  area.onChanged(changes => store.applyChanges(changes))
  await store.loadAccount('/alice')

  await store.reserveSlot('/alice', stamp)
  const remaining = [
    { id: 's2', text: 'second at same time', executeAt: stamp, state: 'Scheduled', hasMedia: false },
  ]
  await store.saveScheduled(remaining)

  assert.deepEqual(await store.releaseMatchingSlots(stamp, { keepScheduled: remaining }), [])
  assert.deepEqual(store.snapshot().used, [stamp])

  // Failed posts do not keep the slot occupied.
  const onlyFailed = [{ id: 's3', text: 'failed', executeAt: stamp, state: 'Failed', hasMedia: false }]
  await store.saveScheduled(onlyFailed)
  assert.deepEqual(await store.releaseMatchingSlots(stamp, { keepScheduled: onlyFailed }), [stamp])
  assert.deepEqual(store.snapshot().used, [])
})

test('reconcileSlots releases deleted and legacy stale slots while protecting fresh in-flight reservations', async () => {
  let currentNow = 1_000_000
  const legacyStale = 2_000_000
  const confirmedThenDeleted = 3_000_000
  const freshInFlight = 4_000_000

  const area = makeMemoryStorage({
    '/alice:times': ['10:00', '14:00'],
    ['/alice:slot:' + legacyStale]: true,
    ['/alice:slot:' + confirmedThenDeleted]: { reservedAt: currentNow - 2_000 },
    '/alice:scheduled': [
      { id: 'c1', text: 'was on X', executeAt: confirmedThenDeleted, state: 'Scheduled', hasMedia: false },
    ],
  })

  const store = createStore(area, { now: () => currentNow })
  area.onChanged(changes => store.applyChanges(changes))
  await store.loadAccount('/alice')

  // Fresh reservation created just before an in-flight fetch returns.
  await store.reserveSlot('/alice', freshInFlight)
  const previousScheduled = store.snapshot().scheduled

  // Live X fetch returns empty:
  // - legacyStale (reservedAt === null) is released immediately
  // - confirmedThenDeleted (was in previousScheduled, now gone) is released immediately even though < 15s old
  // - freshInFlight (just reserved, never seen on X yet, within 15s grace window) is preserved
  const releasedFirst = await store.reconcileSlots([], {
    previousScheduled,
    fetchStartedAt: currentNow,
  })
  assert.deepEqual(releasedFirst, [legacyStale, confirmedThenDeleted])
  assert.deepEqual(store.snapshot().used, [freshInFlight])
  assert.deepEqual(store.getPendingSlots(), [freshInFlight])
  assert.equal(store.hasUnconfirmedSlotOlderThan(15_000, currentNow), false)

  // Once the grace window expires and the post still never appeared on X (e.g., rejected), it is released.
  currentNow += 20_000
  assert.equal(store.hasUnconfirmedSlotOlderThan(15_000, currentNow), true)
  const releasedLater = await store.reconcileSlots([], {
    previousScheduled: [],
    fetchStartedAt: currentNow,
  })
  assert.deepEqual(releasedLater, [freshInFlight])
  assert.deepEqual(store.snapshot().used, [])
})

test('getOccupiedSlots includes active scheduled posts from X and skips failed or past posts', async () => {
  const baseNow = new Date(2026, 11, 22, 9, 0)
  const slot1 = +new Date(2026, 11, 22, 10, 0)
  const slot2 = +new Date(2026, 11, 22, 14, 0)
  const past = +new Date(2026, 11, 22, 8, 0)

  const area = makeMemoryStorage({
    '/alice:times': ['10:00', '14:00'],
    '/alice:scheduled': [
      { id: 'p1', text: 'past', executeAt: past, state: 'Scheduled', hasMedia: false },
      { id: 'f1', text: 'failed', executeAt: slot2, state: 'Failed', hasMedia: false },
      { id: 'x1', text: 'scheduled on mobile', executeAt: slot1, state: 'Scheduled', hasMedia: false },
    ],
  })

  const store = createStore(area, { now: () => +baseNow })
  await store.loadAccount('/alice')

  assert.deepEqual(store.getOccupiedSlots(), [slot1])
  assert.equal(+nextSlot(store.snapshot().times, store.getOccupiedSlots(), baseNow), slot2)
})
