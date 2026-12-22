const test = require('node:test')
const assert = require('node:assert/strict')
const { createStore } = require('../src/storage.js')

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
