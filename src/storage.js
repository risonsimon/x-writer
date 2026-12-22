(() => {
  const XW = (globalThis.__XWriter ||= {})

  const SLOT_MATCH_TOLERANCE_MS = 60_000
  const PENDING_SLOT_GRACE_MS = 15_000

  function parseSlotMeta(value) {
    if (value && typeof value === 'object' && Number.isFinite(value.reservedAt)) {
      return { reservedAt: value.reservedAt }
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return { reservedAt: value }
    }
    return { reservedAt: null }
  }

  function isActiveScheduledItem(item) {
    return Boolean(item && item.state !== 'Failed' && Number.isFinite(item.executeAt))
  }

  function hasMatchingScheduled(items, stamp, toleranceMs = SLOT_MATCH_TOLERANCE_MS) {
    if (!Array.isArray(items) || !Number.isFinite(stamp)) return false
    return items.some(item => isActiveScheduledItem(item) && Math.abs(item.executeAt - stamp) < toleranceMs)
  }

  function createStore(area, { now = () => Date.now() } = {}) {
    let account = null
    let loadedAccount = null
    let times = []
    let used = []
    let drafts = []
    let posts = []
    let scheduled = []
    const slotMeta = new Map()
    const confirmedSlots = new Set()
    const pendingRemovals = new Set()

    const prefix = () => account + ':'
    const slotPrefix = () => account + ':slot:'
    const draftPrefix = () => account + ':draft:'

    function sortDrafts(list) {
      return list.sort((a, b) => b.time - a.time)
    }

    function pruneSlotCaches(currentNow) {
      for (const stamp of slotMeta.keys()) {
        if (stamp <= currentNow || !used.includes(stamp)) slotMeta.delete(stamp)
      }
      for (const stamp of confirmedSlots) {
        if (stamp <= currentNow || !used.includes(stamp)) confirmedSlots.delete(stamp)
      }
    }

    function snapshot() {
      return { account, loadedAccount, times, used, drafts, posts, scheduled }
    }

    async function loadAccount(nextAccount) {
      account = nextAccount
      loadedAccount = null
      times = []
      used = []
      drafts = []
      posts = []
      scheduled = []
      slotMeta.clear()
      confirmedSlots.clear()
      pendingRemovals.clear()
      if (!account) return snapshot()

      const data = await area.get(null)
      if (account !== nextAccount) return snapshot()
      const currentNow = now()
      const sPrefix = slotPrefix()
      const dPrefix = draftPrefix()
      const expired = []
      const nextUsed = []
      const nextDrafts = []

      for (const [key, value] of Object.entries(data)) {
        if (key === account + ':times') {
          times = Array.isArray(value) ? value : []
        } else if (key === account + ':posts') {
          posts = Array.isArray(value) ? value : []
        } else if (key === account + ':scheduled') {
          scheduled = Array.isArray(value) ? value : []
        } else if (key.startsWith(sPrefix)) {
          const stamp = Number(key.slice(sPrefix.length))
          if (Number.isFinite(stamp) && stamp > currentNow) {
            nextUsed.push(stamp)
            slotMeta.set(stamp, parseSlotMeta(value))
          } else {
            expired.push(key)
          }
        } else if (key.startsWith(dPrefix) && value) {
          nextDrafts.push(value)
        }
      }

      used = nextUsed.sort((a, b) => a - b)
      drafts = sortDrafts(nextDrafts)
      loadedAccount = account

      if (expired.length) {
        for (const key of expired) pendingRemovals.add(key)
        area.remove(expired)
      }

      return snapshot()
    }

    /**
     * Incrementally applies chrome.storage.onChanged deltas for the active account.
     * Avoids full storage.get(null) reads and redundant UI re-renders.
     */
    function applyChanges(changes) {
      const result = { queueChanged: false, draftsChanged: false, postsChanged: false, scheduledChanged: false }
      if (!account || !changes) return result

      const acctPrefix = prefix()
      const sPrefix = slotPrefix()
      const dPrefix = draftPrefix()
      const currentNow = now()
      let usedDirty = false
      let draftsDirty = false

      for (const [key, change] of Object.entries(changes)) {
        if (pendingRemovals.delete(key)) continue
        if (!key.startsWith(acctPrefix)) continue

        if (key === account + ':times') {
          times = Array.isArray(change.newValue) ? change.newValue : []
          result.queueChanged = true
        } else if (key === account + ':posts') {
          posts = Array.isArray(change.newValue) ? change.newValue : []
          result.postsChanged = true
        } else if (key === account + ':scheduled') {
          scheduled = Array.isArray(change.newValue) ? change.newValue : []
          result.scheduledChanged = true
        } else if (key.startsWith(sPrefix)) {
          const stamp = Number(key.slice(sPrefix.length))
          if (!Number.isFinite(stamp)) continue
          const without = used.filter(t => t !== stamp && t > currentNow)
          if (change.newValue && stamp > currentNow) {
            without.push(stamp)
            slotMeta.set(stamp, parseSlotMeta(change.newValue))
          } else {
            slotMeta.delete(stamp)
            confirmedSlots.delete(stamp)
          }
          used = without
          usedDirty = true
          result.queueChanged = true
        } else if (key.startsWith(dPrefix)) {
          const id = key.slice(dPrefix.length)
          drafts = drafts.filter(d => d.id !== id)
          if (change.newValue) drafts.push(change.newValue)
          draftsDirty = true
          result.draftsChanged = true
        }
      }

      if (usedDirty) {
        used.sort((a, b) => a - b)
        pruneSlotCaches(currentNow)
      }
      if (draftsDirty) sortDrafts(drafts)
      return result
    }

    function isSlotReserved(stamp) {
      return used.includes(stamp) || hasMatchingScheduled(scheduled, stamp)
    }

    function getOccupiedSlots(currentNow = now()) {
      const set = new Set()
      for (const stamp of used) {
        if (stamp > currentNow) set.add(stamp)
      }
      for (const item of scheduled) {
        if (isActiveScheduledItem(item) && item.executeAt > currentNow) {
          set.add(item.executeAt)
        }
      }
      return [...set].sort((a, b) => a - b)
    }

    function getPendingSlots(currentNow = now()) {
      return used.filter(stamp => stamp > currentNow && !hasMatchingScheduled(scheduled, stamp))
    }

    function hasUnconfirmedSlotOlderThan(ageMs = PENDING_SLOT_GRACE_MS, currentNow = now()) {
      for (const stamp of used) {
        if (stamp <= currentNow) continue
        if (hasMatchingScheduled(scheduled, stamp)) continue
        const reservedAt = slotMeta.get(stamp)?.reservedAt ?? null
        if (reservedAt === null || currentNow - reservedAt >= ageMs) return true
      }
      return false
    }

    async function addTime(time) {
      if (!account || !time) return false
      const next = [...new Set([...times, time])].sort()
      await area.set({ [account + ':times']: next })
      return true
    }

    async function removeTime(time) {
      if (!account) return
      await area.set({ [account + ':times']: times.filter(t => t !== time) })
    }

    function reserveSlot(owner, stamp) {
      if (!owner || !Number.isFinite(stamp)) return
      const reservedAt = now()
      if (owner === account && stamp > reservedAt) {
        if (!used.includes(stamp)) {
          used = [...used, stamp].sort((a, b) => a - b)
        }
        slotMeta.set(stamp, { reservedAt })
      }
      return area.set({ [owner + ':slot:' + stamp]: { reservedAt } })
    }

    function releaseSlots(stamps) {
      if (!account || !Array.isArray(stamps) || !stamps.length) return Promise.resolve()
      const unique = [...new Set(stamps)].filter(Number.isFinite)
      if (!unique.length) return Promise.resolve()
      const removeSet = new Set(unique)
      used = used.filter(t => !removeSet.has(t))
      for (const stamp of unique) {
        slotMeta.delete(stamp)
        confirmedSlots.delete(stamp)
      }
      const keys = unique.map(stamp => account + ':slot:' + stamp)
      return area.remove(keys.length === 1 ? keys[0] : keys)
    }

    function releaseSlot(stamp) {
      if (!account || !Number.isFinite(stamp)) return
      return releaseSlots([stamp])
    }

    async function releaseMatchingSlots(
      executeAt,
      { keepScheduled = scheduled, toleranceMs = SLOT_MATCH_TOLERANCE_MS } = {}
    ) {
      if (!account || !Number.isFinite(executeAt)) return []
      if (hasMatchingScheduled(keepScheduled, executeAt, toleranceMs)) return []
      const matching = used.filter(stamp => Math.abs(stamp - executeAt) < toleranceMs)
      if (!matching.length) return []
      await releaseSlots(matching)
      return matching
    }

    /**
     * Reconciles local slot reservations against the live scheduled posts from X.
     * Releases slots whose posts were deleted, rescheduled, or rejected on X while
     * preserving brand-new in-flight reservations within the grace window.
     */
    async function reconcileSlots(
      nextScheduled,
      {
        previousScheduled = scheduled,
        fetchStartedAt = now(),
        graceMs = PENDING_SLOT_GRACE_MS,
        toleranceMs = SLOT_MATCH_TOLERANCE_MS,
      } = {}
    ) {
      if (!account || !Array.isArray(nextScheduled)) return []
      const toRelease = []
      for (const stamp of used) {
        if (hasMatchingScheduled(nextScheduled, stamp, toleranceMs)) {
          confirmedSlots.add(stamp)
          continue
        }
        const wasConfirmed = confirmedSlots.has(stamp) || hasMatchingScheduled(previousScheduled, stamp, toleranceMs)
        const reservedAt = slotMeta.get(stamp)?.reservedAt ?? null
        const isFreshInFlight = !wasConfirmed && reservedAt !== null && fetchStartedAt - reservedAt < graceMs
        if (!isFreshInFlight) toRelease.push(stamp)
      }
      if (toRelease.length) await releaseSlots(toRelease)
      return toRelease
    }

    async function saveDraft(id, text, spans = []) {
      if (!account) return null
      const draft = spans?.length ? { id, text, spans, time: now() } : { id, text, time: now() }
      await area.set({ [account + ':draft:' + id]: draft })
      return draft
    }

    async function deleteDraft(id) {
      if (!account) return
      await area.remove(account + ':draft:' + id)
    }

    async function savePosts(nextPosts) {
      if (!account) return
      posts = nextPosts
      await area.set({ [account + ':posts']: nextPosts })
    }

    async function saveScheduled(nextScheduled) {
      if (!account) return
      scheduled = nextScheduled
      await area.set({ [account + ':scheduled']: nextScheduled })
    }

    return {
      snapshot,
      loadAccount,
      applyChanges,
      isSlotReserved,
      getOccupiedSlots,
      getPendingSlots,
      hasUnconfirmedSlotOlderThan,
      addTime,
      removeTime,
      reserveSlot,
      releaseSlot,
      releaseSlots,
      releaseMatchingSlots,
      reconcileSlots,
      saveDraft,
      deleteDraft,
      savePosts,
      saveScheduled,
    }
  }

  const api = { createStore, SLOT_MATCH_TOLERANCE_MS, PENDING_SLOT_GRACE_MS }
  XW.storage = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
