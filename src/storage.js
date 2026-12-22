(() => {
  const XW = (globalThis.__XWriter ||= {})

  function createStore(area, { now = () => Date.now() } = {}) {
    let account = null
    let loadedAccount = null
    let times = []
    let used = []
    let drafts = []
    let posts = []
    let scheduled = []
    const pendingRemovals = new Set()

    const prefix = () => account + ':'
    const slotPrefix = () => account + ':slot:'
    const draftPrefix = () => account + ':draft:'

    function sortDrafts(list) {
      return list.sort((a, b) => b.time - a.time)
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
          if (Number.isFinite(stamp) && stamp > currentNow) nextUsed.push(stamp)
          else expired.push(key)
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
          if (change.newValue && stamp > currentNow) without.push(stamp)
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

      if (usedDirty) used.sort((a, b) => a - b)
      if (draftsDirty) sortDrafts(drafts)
      return result
    }

    function isSlotReserved(stamp) {
      return used.includes(stamp)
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
      if (!owner) return
      return area.set({ [owner + ':slot:' + stamp]: true })
    }

    function releaseSlot(stamp) {
      if (!account) return
      return area.remove(account + ':slot:' + stamp)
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
      addTime,
      removeTime,
      reserveSlot,
      releaseSlot,
      saveDraft,
      deleteDraft,
      savePosts,
      saveScheduled,
    }
  }

  const api = { createStore }
  XW.storage = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
