const test = require('node:test')
const assert = require('node:assert/strict')
const {
  nextSlot,
  applyJitter,
  parseMonthLabel,
  formatScheduledTime,
  toDatetimeLocalValue,
  parseDatetimeLocalValue,
  waitForControl,
  isDaySelected,
  scheduledLabel,
} = require('../src/schedule.js')

const now = new Date(2026, 11, 31, 9, 0)

test('nextSlot selects the earliest daily time with two minutes of lead time', () => {
  assert.equal(+nextSlot(['17:10', '09:01', '09:02'], [], now), +new Date(2026, 11, 31, 9, 2))
})

test('nextSlot skips reserved times and rolls into the next year', () => {
  assert.equal(
    +nextSlot(['09:00', '10:00'], [+new Date(2026, 11, 31, 10)], now),
    +new Date(2027, 0, 1, 9)
  )
})

test('nextSlot returns null when no daily times are configured', () => {
  assert.equal(nextSlot([], [], now), null)
})

test('nextSlot skips a nonexistent time at the daylight saving spring-forward change', () => {
  const zone = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    assert.equal(
      +nextSlot(['02:30'], [], new Date(2027, 2, 14, 1)),
      +new Date(2027, 2, 15, 2, 30)
    )
  } finally {
    if (zone) process.env.TZ = zone
    else delete process.env.TZ
  }
})

test('nextSlot treats jittered reservations within ±2 minutes as occupying that daily slot', () => {
  const jitteredTenAm = +new Date(2026, 11, 31, 10, 2)
  // 10:00 is occupied by the 10:02 reservation, so nextSlot moves to 10:05.
  assert.equal(
    +nextSlot(['10:00', '10:05'], [jitteredTenAm], now),
    +new Date(2026, 11, 31, 10, 5)
  )
  // 09:58 reservation also occupies the 10:00 slot.
  const earlyTenAm = +new Date(2026, 11, 31, 9, 58)
  assert.equal(
    +nextSlot(['10:00', '17:00'], [earlyTenAm], now),
    +new Date(2026, 11, 31, 17, 0)
  )
})

test('applyJitter offsets by -2 to +2 minutes and respects minimum lead time and midnight rollover', () => {
  const base = new Date(2026, 11, 31, 10, 0)
  assert.equal(+applyJitter(base, { now, random: () => 0 }), +new Date(2026, 11, 31, 9, 58))
  assert.equal(+applyJitter(base, { now, random: () => 0.5 }), +new Date(2026, 11, 31, 10, 0))
  assert.equal(+applyJitter(base, { now, random: () => 0.999 }), +new Date(2026, 11, 31, 10, 2))

  // At the exact 2-minute lead boundary, negative offsets are excluded so time stays >= now + 2m.
  const edgeBase = new Date(2026, 11, 31, 9, 2)
  assert.equal(+applyJitter(edgeBase, { now, random: () => 0 }), +new Date(2026, 11, 31, 9, 2))
  assert.equal(+applyJitter(edgeBase, { now, random: () => 0.999 }), +new Date(2026, 11, 31, 9, 4))

  // Midnight rollover cleanly steps back to 23:58 the previous day.
  const midnight = new Date(2027, 0, 1, 0, 0)
  assert.equal(+applyJitter(midnight, { now, random: () => 0 }), +new Date(2026, 11, 31, 23, 58))
})

test('parseMonthLabel parses English month headers independently of timezone', () => {
  assert.equal(parseMonthLabel('January 2027'), 2027 * 12 + 0)
  assert.equal(parseMonthLabel('December 2026'), 2026 * 12 + 11)
  assert.ok(parseMonthLabel('February 2027') < parseMonthLabel('March 2027'))
  assert.equal(parseMonthLabel('Next month'), null)
  assert.equal(parseMonthLabel(''), null)
})

test('formatScheduledTime formats Today, Tomorrow, same-year, and next-year timestamps', () => {
  const ref = new Date(2026, 11, 22, 10, 0)
  assert.equal(formatScheduledTime(new Date(2026, 11, 22, 19, 8), ref), 'Today, 7:08 PM')
  assert.equal(formatScheduledTime(new Date(2026, 11, 23, 9, 0), ref), 'Tomorrow, 9:00 AM')
  assert.match(formatScheduledTime(new Date(2026, 11, 25, 14, 30), ref), /^Fri, Dec 25, 2:30\sPM$/)
  assert.match(formatScheduledTime(new Date(2027, 0, 2, 8, 15), ref), /^Sat, Jan 2, 2027, 8:15\sAM$/)
  assert.equal(formatScheduledTime(NaN, ref), '')
})

test('toDatetimeLocalValue and parseDatetimeLocalValue round-trip local wall-clock times', () => {
  const stamp = +new Date(2026, 11, 22, 19, 8)
  const local = toDatetimeLocalValue(stamp)
  assert.equal(local, '2026-12-22T19:08')
  assert.equal(parseDatetimeLocalValue(local), stamp)
  assert.equal(parseDatetimeLocalValue('2026-02-31T10:00'), null)
  assert.equal(parseDatetimeLocalValue('invalid'), null)
})

test('waitForControl resolves immediately when value is already present', async () => {
  const result = await waitForControl(() => 'ready')
  assert.equal(result, 'ready')
})

test('waitForControl reacts via MutationObserver without waiting for polling intervals', async () => {
  let state = null
  let triggerMutation = null
  let disconnected = false

  class FakeObserver {
    constructor(cb) { triggerMutation = cb }
    observe() {}
    disconnect() { disconnected = true }
  }

  const start = Date.now()
  const promise = waitForControl(() => state, {
    root: {},
    timeout: 1000,
    Observer: FakeObserver,
  })

  queueMicrotask(() => {
    state = 'mounted'
    triggerMutation()
  })

  const value = await promise
  assert.equal(value, 'mounted')
  assert.equal(disconnected, true)
  assert.ok(Date.now() - start < 50, 'should resolve via observer microtask, not slow poll')
})

test('waitForControl disconnects observer and rejects on timeout', async () => {
  let disconnected = false
  class FakeObserver {
    observe() {}
    disconnect() { disconnected = true }
  }

  await assert.rejects(
    waitForControl(() => null, { root: {}, timeout: 25, Observer: FakeObserver }),
    /Check the date and time in the X calendar/
  )
  assert.equal(disconnected, true)
})

test('isDaySelected supports ARIA states and X brand highlight class', () => {
  const makeBtn = ({ pressed, selected, classes = [] }) => ({
    getAttribute: name => (name === 'aria-pressed' ? pressed : name === 'aria-selected' ? selected : null),
    classList: { contains: cls => classes.includes(cls) },
  })
  assert.equal(isDaySelected(makeBtn({ pressed: 'true' })), true)
  assert.equal(isDaySelected(makeBtn({ selected: 'true' })), true)
  assert.equal(isDaySelected(makeBtn({ classes: ['bg-btn-brand'] })), true)
  assert.equal(isDaySelected(makeBtn({})), false)
})

test('scheduledLabel reads leaf textContent without innerText and falls back cleanly', () => {
  const leafForm = {
    querySelectorAll: () => [
      { children: [], textContent: '  Will send on Wed, Dec 23, 2026 at 9:00 AM  ' },
    ],
    get innerText() {
      throw new Error('should not touch innerText on leaf fast path')
    },
  }
  assert.equal(scheduledLabel(leafForm), 'Will send on Wed, Dec 23, 2026 at 9:00 AM')

  const splitForm = {
    querySelectorAll: () => [
      { children: [], textContent: 'Will send on ' },
      { children: [], textContent: 'Thu, Dec 24' },
    ],
    innerText: 'Post\nWill send on Thu, Dec 24, 2026 at 10:00 AM\nSchedule',
  }
  assert.equal(scheduledLabel(splitForm), 'Will send on Thu, Dec 24, 2026 at 10:00 AM')
})
