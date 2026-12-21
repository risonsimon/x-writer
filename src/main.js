(() => {
  const { routes, storage, schedule, sidebar: sidebarMod, xAdapter } = globalThis.__XWriter

  const root = document.documentElement
  const SCENE_COUNT = 4
  const SCENE_KEY = 'xw:scene'
  let scene = 0

  function nextSceneOnLoad() {
    try {
      const raw = localStorage.getItem(SCENE_KEY)
      const prev = raw === null ? -1 : Number(raw)
      return Number.isInteger(prev) && prev >= 0 ? (prev + 1) % SCENE_COUNT : 0
    } catch {
      return Math.floor(Math.random() * SCENE_COUNT)
    }
  }

  // Synchronous document_start paint guard: hide the home feed before first frame.
  const initialHome =
    routes.isHome(location.pathname) || routes.isComposing(location.pathname) || routes.isBlocked(location.pathname)
  root.setAttribute('xw', '')
  root.toggleAttribute('xw-home', initialHome)

  const store = storage.createStore(chrome.storage.local)

  let account = null
  let form = null
  let editor = null
  let saveBtn = null
  let queueBtn = null
  let activeDraftId = undefined
  let prepared = null
  let busy = false

  // Scoped observers (only active when actually needed — zero 1s polling, zero idle CPU).
  let bodyWaitObserver = null
  let bootObserver = null
  let toolbarObserver = null
  let stageObserver = null
  let profileObserver = null
  let profileDebounceTimer = null
  let syncQueued = false

  const ui = sidebarMod.createSidebar({
    onBrandClick: () => setBackground(scene + 1),
    onNewPost: () => loadDraft({ text: '' }),
    onNavigate: href => routes.navigateSpa(href),
    onAddTime: async time => {
      if (!account || !time) {
        ui.notify('Select a time while signed in.')
        return false
      }
      return store.addTime(time)
    },
    onRemoveTime: time => store.removeTime(time),
    onReleaseSlot: stamp => {
      if (confirm('Make this time available again? This does not cancel the post on X.')) {
        store.releaseSlot(stamp)
      }
    },
    onLoadDraft: item => loadDraft(item),
    onDeleteDraft: async item => {
      if (!confirm('Delete this saved draft?')) return
      await store.deleteDraft(item.id)
      if (activeDraftId === item.id) activeDraftId = undefined
    },
  })

  function setBackground(index) {
    scene = ((index % SCENE_COUNT) + SCENE_COUNT) % SCENE_COUNT
    try { localStorage.setItem(SCENE_KEY, String(scene)) } catch {}
    ui.setScene(chrome.runtime.getURL('scenes/' + scene + '.webp'))
  }

  // Advance and start decoding the next scene synchronously at document_start so it never flashes.
  setBackground(nextSceneOnLoad())
  ui.setVisibility({ home: initialHome, backdrop: initialHome, back: false })

  function updateNextSlotLabel() {
    const { times, used } = store.snapshot()
    const next = schedule.nextSlot(times, used)
    ui.renderNext(next, schedule.formatSlotLabel)
    if (queueBtn) {
      queueBtn.title = next ? 'Queue for ' + schedule.formatSlotLabel(next) + ' (±2m)' : 'Set daily posting times'
    }
  }

  function renderQueueSection() {
    const { times, used } = store.snapshot()
    updateNextSlotLabel()
    ui.renderQueue(times, used, schedule.formatSlotLabel)
  }

  function updateSaveButtonState() {
    if (!saveBtn || !editor) return
    saveBtn.disabled = !account || !editor.value.trim()
    if (!editor.value) activeDraftId = undefined
  }

  function loadDraft(item) {
    if (!editor) return
    if (xAdapter.hasAttachmentsOrPoll(form)) {
      ui.notify('Remove attachments or polls before changing drafts')
      return
    }
    if (
      editor.value &&
      editor.value !== item.text &&
      !confirm('Replace the current text? Attachments and schedule settings will stay in the editor.')
    ) {
      return
    }
    xAdapter.setTextareaValue(editor, item.text)
    activeDraftId = item.id
    if (innerWidth < 800) ui.setCollapsed(true)
  }

  async function saveDraft() {
    if (!account || !editor?.value.trim()) return
    activeDraftId ||= crypto.randomUUID()
    try {
      await store.saveDraft(activeDraftId, editor.value)
      ui.notify('Text draft saved on this device')
    } catch {
      ui.notify('Could not save this draft')
    }
  }

  async function enqueuePost() {
    if (busy || !account) return
    const { times, used } = store.snapshot()
    const baseDate = schedule.nextSlot(times, used)
    if (!baseDate) {
      ui.openQueueSettings()
      return
    }
    if (!editor?.value.trim()) return ui.notify('Write a post first.')
    if (schedule.scheduledLabel(form)) return ui.notify('Remove the current schedule first.')
    const date = schedule.applyJitter(baseDate, { used })
    busy = true
    prepared = null
    try {
      const owner = account
      const stamp = +date
      const selection = await schedule.prepareSlot(form, date)
      prepared = { owner, stamp, selection }
      ui.notify('Check ' + schedule.formatSlotLabel(date) + ' and select Schedule.')
    } catch (error) {
      ui.notify(error.message)
    } finally {
      busy = false
    }
  }

  function handleSubmission(event) {
    if (!prepared || !xAdapter.isSubmissionEvent(event, form)) return
    const { owner, stamp, selection } = prepared
    if (owner !== account || schedule.scheduledLabel(form) !== selection) return
    if (store.isSlotReserved(stamp)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      ui.notify('This time is reserved. Choose another time.')
      return
    }
    store.reserveSlot(owner, stamp)
    prepared = null
  }

  function disconnectComposerObservers() {
    toolbarObserver?.disconnect()
    toolbarObserver = null
    stageObserver?.disconnect()
    stageObserver = null
  }

  function disconnectProfileObserver() {
    profileObserver?.disconnect()
    profileObserver = null
    clearTimeout(profileDebounceTimer)
    profileDebounceTimer = null
  }

  function resetComposer() {
    disconnectComposerObservers()
    xAdapter.clearComposerPath(document, form)
    queueBtn?.remove()
    saveBtn?.remove()
    prepared = null
    form = editor = saveBtn = queueBtn = activeDraftId = undefined
  }

  function ensureComposerButtons() {
    if (!form || !saveBtn || !queueBtn) return false
    const post = xAdapter.findPostButton(form)
    if (!post) return false
    if (saveBtn.nextSibling !== post || queueBtn.nextSibling !== saveBtn || !saveBtn.isConnected) {
      post.setAttribute('xw-post', '')
      post.parentElement?.setAttribute('xw-post-bar', '')
      post.before(queueBtn, saveBtn)
    }
    if (!toolbarObserver && post.parentElement) {
      toolbarObserver = new MutationObserver(() => {
        if (!form?.isConnected) return
        ensureComposerButtons()
      })
      toolbarObserver.observe(post.parentElement, { childList: true })
    }
    updateSaveButtonState()
    return true
  }

  function mountComposer(el) {
    resetComposer()
    editor = el
    form = el.closest('form')
    if (!form) return

    xAdapter.markComposerPath(form)
    el.placeholder = 'Write a post...'

    saveBtn = document.createElement('button')
    saveBtn.id = 'xw-save'
    saveBtn.type = 'button'
    saveBtn.title = 'Save draft (text only)'
    saveBtn.innerHTML = sidebarMod.icon('M5 3h14v18l-7-5-7 5z') + '<span>Save draft</span>'
    saveBtn.onclick = saveDraft

    queueBtn = document.createElement('button')
    queueBtn.id = 'xw-queue'
    queueBtn.type = 'button'
    queueBtn.ariaLabel = 'Add to post queue'
    queueBtn.innerHTML = sidebarMod.icon('M3 5h14M3 11h7M3 17h5M21 16a5 5 0 1 1-10 0 5 5 0 1 1 10 0M16 13v3l2 1') + '<span>Queue</span>'
    queueBtn.onclick = enqueuePost

    updateNextSlotLabel()
    el.addEventListener('input', () => {
      if (el !== editor) return
      updateSaveButtonState()
    })

    ensureComposerButtons()

    // Watch direct childList on every ancestor from form up to document.body (non-subtree!)
    // plus xw-form attribute changes. Zero subtree overhead while typing, yet reacts in the
    // same microtask before paint if X's x-web client swaps form or any wrapper ancestor.
    stageObserver = new MutationObserver(() => {
      if (!editor?.isConnected || !form?.isConnected || !form.hasAttribute('xw-form')) {
        resetComposer()
        sync()
      }
    })
    stageObserver.observe(form, { attributes: true, attributeFilter: ['xw-form'] })
    for (let node = form.parentElement; node; node = node.parentElement) {
      stageObserver.observe(node, { childList: true })
      if (node === document.body) break
    }
  }

  async function syncAccount() {
    const found = xAdapter.findAccountHandle(document)
    if (!found || found.account === account) return
    account = found.account
    activeDraftId = undefined
    ui.setProfileHref(found.href)
    const state = await store.loadAccount(account)
    if (state.loadedAccount !== account) return
    renderQueueSection()
    ui.renderDrafts(state.drafts)
    ui.renderPosts(state.posts)
    updateSaveButtonState()
    collectPostsIfProfile()
  }

  function collectPostsIfProfile() {
    if (!routes.isProfile(location.pathname, account)) return
    const state = store.snapshot()
    if (state.loadedAccount !== account) return
    const found = xAdapter.collectProfilePosts(document, account)
    const { posts: nextPosts, changed } = xAdapter.mergePosts(state.posts, found)
    if (changed) store.savePosts(nextPosts)
  }

  function ensureProfileObserver() {
    if (profileObserver) return true
    const main = document.querySelector('main')
    if (!main) return false
    profileObserver = new MutationObserver(() => {
      clearTimeout(profileDebounceTimer)
      profileDebounceTimer = setTimeout(collectPostsIfProfile, 250)
    })
    profileObserver.observe(main, { childList: true, subtree: true })
    return true
  }

  function setBootObserverActive(active) {
    if (active && !bootObserver && document.body) {
      bootObserver = new MutationObserver(() => {
        if (routes.isHome(location.pathname) && !editor?.isConnected) {
          sync()
        } else {
          scheduleSync()
        }
      })
      bootObserver.observe(document.body, { childList: true, subtree: true })
    } else if (!active && bootObserver) {
      bootObserver.disconnect()
      bootObserver = null
    }
  }

  function sync() {
    if (!document.body) return
    const path = location.pathname

    if (routes.isBlocked(path)) {
      location.replace('/home')
      return
    }

    syncAccount()
    ui.ensureMounted()

    const loggedOut = xAdapter.isLoggedOut(document)
    const writing = routes.isHome(path) && !loggedOut
    const thread = routes.isComposing(path)

    root.toggleAttribute('xw-home', writing || thread)
    root.toggleAttribute('xw-thread', thread)
    ui.setVisibility({
      home: writing,
      backdrop: writing || thread,
      back: !writing && !thread && Boolean(account),
    })

    if (thread) {
      disconnectProfileObserver()
      setBootObserverActive(!account)
      return
    }

    if (!writing) {
      if (form) resetComposer()
      let waitingForProfileMain = false
      if (routes.isProfile(path, account)) {
        collectPostsIfProfile()
        waitingForProfileMain = !ensureProfileObserver()
      } else {
        disconnectProfileObserver()
      }
      // Keep boot observer only until account (and profile <main>, if on profile) mounts.
      setBootObserverActive((!account && !loggedOut) || waitingForProfileMain)
      return
    }

    disconnectProfileObserver()
    const el = xAdapter.findComposerTextarea(document)
    ui.setLoading(!el)

    if (!el) {
      // Wait for X to render the home composer (or login links).
      setBootObserverActive(true)
      return
    }

    let buttonsMounted = false
    if (el !== editor) {
      mountComposer(el)
      buttonsMounted = Boolean(saveBtn?.isConnected && queueBtn?.isConnected)
    } else {
      buttonsMounted = ensureComposerButtons()
    }

    // Steady state reached: disconnect the expensive body observer!
    setBootObserverActive(!account || !buttonsMounted)
  }

  function scheduleSync() {
    if (syncQueued) return
    syncQueued = true
    requestAnimationFrame(() => {
      syncQueued = false
      sync()
    })
  }

  // Incremental storage listener: zero storage.get(null) scans, zero double refreshes.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    const { queueChanged, draftsChanged, postsChanged } = store.applyChanges(changes)
    const state = store.snapshot()
    if (queueChanged) renderQueueSection()
    if (draftsChanged) ui.renderDrafts(state.drafts)
    if (postsChanged) ui.renderPosts(state.posts)
  })

  // Reserve queued slots on BOTH button click AND Cmd/Ctrl+Enter submission.
  document.addEventListener('click', handleSubmission, true)
  document.addEventListener('keydown', handleSubmission, true)

  // Keep the editor concealed while X creates the thread dialog and updates history.
  document.addEventListener('click', event => {
    if (routes.isHome(location.pathname) && event.target.closest?.('[aria-label="Add another post"]')) {
      root.setAttribute('xw-thread', '')
    }
  }, true)

  // Native Navigation API for instant SPA route transitions (replaces 1s setInterval polling).
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener('currententrychange', scheduleSync)
  } else {
    window.addEventListener('popstate', scheduleSync)
  }

  // Lightweight time-of-day timers only (paused when tab is hidden).
  setInterval(() => {
    if (!document.hidden && routes.isHome(location.pathname)) updateNextSlotLabel()
  }, 30_000)

  setInterval(() => {
    if (!document.hidden && routes.isHome(location.pathname)) setBackground(scene + 1)
  }, 600_000)

  // Mount as soon as document.body appears, then immediately disconnect bodyWaitObserver.
  if (document.body) {
    sync()
  } else {
    bodyWaitObserver = new MutationObserver(() => {
      if (!document.body) return
      bodyWaitObserver.disconnect()
      bodyWaitObserver = null
      sync()
    })
    bodyWaitObserver.observe(root, { childList: true })
  }
})()
