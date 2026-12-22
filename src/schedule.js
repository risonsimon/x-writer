(() => {
  const XW = (globalThis.__XWriter ||= {})

  const MONTHS = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ]
  const LEAD_TIME_MS = 120_000
  const JITTER_MINUTES = 2
  const JITTER_MS = JITTER_MINUTES * 60_000
  const DEFAULT_TIMEOUT_MS = 4500

  function isSlotTaken(stamp, used, windowMs = JITTER_MS) {
    for (const reserved of used) {
      if (Math.abs(reserved - stamp) <= windowMs) return true
    }
    return false
  }

  // Daily wall-clock times. Construct each day separately across DST changes.
  function nextSlot(times, used, now = new Date()) {
    if (!times.length) return null
    const sorted = [...new Set(times)].sort()
    const earliest = +now + LEAD_TIME_MS
    for (let day = 0; day < 366; day++) {
      for (const time of sorted) {
        const [h, m] = time.split(':').map(Number)
        if (!Number.isInteger(h) || !Number.isInteger(m)) continue
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m)
        if (date.getHours() !== h || date.getMinutes() !== m) continue
        const stamp = +date
        if (stamp >= earliest && !isSlotTaken(stamp, used)) return date
      }
    }
    return null
  }

  /**
   * Adds a random whole-minute offset in [-maxMinutes, +maxMinutes] so queued posts
   * do not land on the exact same minute every day, while respecting lead time and
   * avoiding collisions with already-reserved timestamps.
   */
  function applyJitter(date, { now = new Date(), used = [], maxMinutes = JITTER_MINUTES, random = Math.random } = {}) {
    const earliest = +now + LEAD_TIME_MS
    const usedSet = new Set(used)
    const candidates = []
    for (let offset = -maxMinutes; offset <= maxMinutes; offset++) {
      const stamp = +date + offset * 60_000
      if (stamp >= earliest && !usedSet.has(stamp)) candidates.push(stamp)
    }
    if (!candidates.length) return new Date(+date)
    const index = Math.min(candidates.length - 1, Math.max(0, Math.floor(random() * candidates.length)))
    return new Date(candidates[index])
  }

  /**
   * Timezone-safe parser for X calendar month headers like "March 2027".
   * Returns a monotonically increasing month index (year * 12 + monthIndex), or null.
   */
  function parseMonthLabel(label) {
    const match = /^([A-Za-z]+)\s+(\d{4})$/.exec(String(label || '').trim())
    if (!match) return null
    const monthIndex = MONTHS.indexOf(match[1].toLowerCase())
    if (monthIndex < 0) return null
    return Number(match[2]) * 12 + monthIndex
  }

  function formatSlotLabel(date) {
    return date.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  }

  function isSameCalendarDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    )
  }

  function formatScheduledTime(dateOrStamp, now = new Date()) {
    const date = dateOrStamp instanceof Date ? dateOrStamp : new Date(dateOrStamp)
    if (Number.isNaN(date.getTime())) return ''

    const timeText = date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    })
    if (isSameCalendarDay(date, now)) return 'Today, ' + timeText

    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    if (isSameCalendarDay(date, tomorrow)) return 'Tomorrow, ' + timeText

    const options = {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }
    if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric'
    return date.toLocaleString('en-US', options)
  }

  function pad2(n) {
    return String(n).padStart(2, '0')
  }

  function toDatetimeLocalValue(dateOrStamp) {
    const date = dateOrStamp instanceof Date ? dateOrStamp : new Date(dateOrStamp)
    if (Number.isNaN(date.getTime())) return ''
    return (
      date.getFullYear() + '-' +
      pad2(date.getMonth() + 1) + '-' +
      pad2(date.getDate()) + 'T' +
      pad2(date.getHours()) + ':' +
      pad2(date.getMinutes())
    )
  }

  function parseDatetimeLocalValue(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || '').trim())
    if (!match) return null
    const [, y, mo, d, h, mi] = match.map(Number)
    const date = new Date(y, mo - 1, d, h, mi, 0, 0)
    if (
      date.getFullYear() !== y ||
      date.getMonth() !== mo - 1 ||
      date.getDate() !== d ||
      date.getHours() !== h ||
      date.getMinutes() !== mi
    ) {
      return null
    }
    return +date
  }

  /**
   * Reacts on the exact DOM mutation microtask instead of polling every 60ms.
   */
  function waitForControl(read, { root, timeout = DEFAULT_TIMEOUT_MS, Observer = globalThis.MutationObserver } = {}) {
    const immediate = read()
    if (immediate) return Promise.resolve(immediate)

    return new Promise((resolve, reject) => {
      const target = root || (typeof document !== 'undefined' && (document.body || document.documentElement))
      let settled = false
      let observer = null
      let pollId = null

      const finish = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timerId)
        if (pollId) clearInterval(pollId)
        observer?.disconnect()
        fn(value)
      }

      const check = () => {
        const value = read()
        if (value) finish(resolve, value)
      }

      const timerId = setTimeout(
        () => finish(reject, new Error('Check the date and time in the X calendar.')),
        timeout
      )

      if (Observer && target) {
        observer = new Observer(check)
        observer.observe(target, { childList: true, subtree: true, attributes: true })
        // Belt-and-suspenders slow fallback for non-attribute JS property updates.
        pollId = setInterval(check, 250)
        // Re-check once after attaching in case a mutation raced before observe().
        check()
      } else {
        pollId = setInterval(check, 20)
      }
    })
  }

  function isDaySelected(button) {
    return Boolean(
      button && (
        button.getAttribute('aria-pressed') === 'true' ||
        button.getAttribute('aria-selected') === 'true' ||
        button.classList?.contains('bg-btn-brand')
      )
    )
  }

  /**
   * Reads X's "Will send on ..." banner without forcing layout reflow via innerText when possible.
   */
  function scheduledLabel(form) {
    if (!form) return undefined
    const candidates = form.querySelectorAll('span, div, p, button')
    for (const el of candidates) {
      if (el.children.length) continue
      const text = el.textContent?.trim()
      if (text && text.startsWith('Will send on ')) return text
    }
    if (typeof form.innerText === 'string') {
      return form.innerText.split('\n').map(line => line.trim()).find(line => line.startsWith('Will send on '))
    }
    return undefined
  }

  async function fillCalendar(trigger, date) {
    const time = date.toTimeString().slice(0, 5)
    const day = date.toLocaleDateString('en-US', { dateStyle: 'full' })
    const month = date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    const targetMonth = date.getFullYear() * 12 + date.getMonth()
    const findTimeInput = () => document.querySelector('input[type=time][aria-label="Enter a time"]')

    if (!findTimeInput()) {
      const options = { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }
      trigger.dispatchEvent(new PointerEvent('pointerdown', { ...options, buttons: 1 }))
      trigger.dispatchEvent(new MouseEvent('mousedown', { ...options, buttons: 1 }))
      trigger.dispatchEvent(new PointerEvent('pointerup', options))
      trigger.dispatchEvent(new MouseEvent('mouseup', options))
      trigger.dispatchEvent(new PointerEvent('click', { ...options, detail: 1 }))
    }

    const panel = (await waitForControl(findTimeInput)).closest('body > div')
    const findButton = label => panel.querySelector('button[aria-label="' + label + '"]')

    for (let i = 0; !findButton(month) && i < 12; i++) {
      const current = [...panel.querySelectorAll('button[aria-label]')]
        .find(b => parseMonthLabel(b.ariaLabel) !== null)
      if (!current) break
      const currentMonth = parseMonthLabel(current.ariaLabel)
      if (currentMonth === null || currentMonth === targetMonth) break
      const direction = currentMonth < targetMonth ? 'Next month' : 'Previous month'
      const arrow = findButton(direction)
      if (!arrow || arrow.disabled || arrow.ariaDisabled === 'true') break
      const previous = current.ariaLabel
      arrow.click()
      await waitForControl(() => !findButton(previous), { root: panel })
    }

    const cell = await waitForControl(
      () => panel.querySelector('button[aria-label="' + day + '"]:not(:disabled)'),
      { root: panel }
    )
    cell.click()
    await waitForControl(
      () => isDaySelected(panel.querySelector('button[aria-label="' + day + '"]')),
      { root: panel }
    )

    const field = findTimeInput()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, time)
    for (const name of ['input', 'change']) field.dispatchEvent(new Event(name, { bubbles: true }))
    await waitForControl(
      () => findTimeInput()?.getAttribute('value') === time && findTimeInput().value === time,
      { root: panel }
    )
    return panel
  }

  async function prepareSlot(form, date) {
    const trigger = form.querySelector('[aria-label="Schedule post"]')
    if (!trigger || trigger.disabled) throw new Error('Scheduling is unavailable for this post.')
    const panel = await fillCalendar(trigger, date)
    // Only apply the calendar selection. Never click the post submission control.
    const apply = [...panel.querySelectorAll('button')]
      .find(b => b.textContent?.trim().split(/\s+/).includes('Schedule') || b.innerText?.split('\n').includes('Schedule'))
    if (!apply || apply.disabled || form.contains(apply)) throw new Error('Check the X calendar.')
    apply.click()
    return waitForControl(() => scheduledLabel(form), { root: form })
  }

  const api = {
    JITTER_MINUTES,
    nextSlot,
    applyJitter,
    parseMonthLabel,
    formatSlotLabel,
    formatScheduledTime,
    toDatetimeLocalValue,
    parseDatetimeLocalValue,
    waitForControl,
    isDaySelected,
    scheduledLabel,
    fillCalendar,
    prepareSlot,
  }
  XW.schedule = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
