(() => {
  const { routes, storage, schedule, richtext, sidebar: sidebarMod, xAdapter } = globalThis.__XWriter

  const root = document.documentElement
  const SCENE_COUNT = 4
  const SCENE_KEY = 'xw:scene'
  const MAX_SCHEDULE_MONTHS = 18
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
  let homeRt = null
  let saveBtn = null
  let queueBtn = null
  let activeDraftId = undefined
  let prepared = null
  let busy = false

  // Inline scheduled post editing state (in home composer)
  let editingScheduled = null
  let editBar = null
  let editTimeInput = null
  let updateBtn = null
  let savingScheduled = false

  // Dialog composer rich-text state (for /compose/post dialogs: threads, media scheduled posts)
  let dialogForm = null
  let dialogEditor = null
  let dialogRt = null
  let dialogToolbarObserver = null

  let noteTweetQueryId = null
  let scheduledLoading = false
  let scheduledError = false
  let scheduledFetchPromise = null
  let scheduledRefetchQueued = false
  let lastScheduledFetchAt = 0
  let scheduledSubmitTimer = null
  let scheduledFollowupTimer = null
  let wasComposing = false

  // Scoped observers (only active when actually needed — zero 1s polling, zero idle CPU).
  let bodyWaitObserver = null
  let bootObserver = null
  let toolbarObserver = null
  let stageObserver = null
  let profileObserver = null
  let profileDebounceTimer = null
  let syncQueued = false

  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')

  const ui = sidebarMod.createSidebar({
    onBrandClick: () => setBackground(scene + 1),
    onNewPost: () => {
      if (editingScheduled) exitScheduledEditMode({ clearText: true })
      else loadDraft({ text: '' })
    },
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
    onOpenScheduled: item => openScheduledPost(item),
    onLoadDraft: item => loadDraft(item),
    onRetryScheduled: () => refreshScheduledPosts({ force: true, forceRediscover: true }),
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

  function publishRichtextState(text = '', spans = []) {
    const richtextOptions = richtext.toRichtextOptions(spans, text)
    document.dispatchEvent(new CustomEvent('xw:richtext-state', {
      detail: JSON.stringify({
        text,
        richtextOptions,
        noteTweetQueryId,
      }),
    }))
  }

  function activeRtController() {
    if (dialogRt && dialogEditor?.isConnected && document.activeElement === dialogEditor) return dialogRt
    if (homeRt && editor?.isConnected && document.activeElement === editor) return homeRt
    if (dialogRt && dialogEditor?.isConnected) return dialogRt
    if (homeRt && editor?.isConnected) return homeRt
    return null
  }

  async function ensureNoteTweetQueryId() {
    if (noteTweetQueryId) return noteTweetQueryId
    const id = await xAdapter.discoverNoteTweetQueryId()
    if (id) {
      noteTweetQueryId = id
      const active = activeRtController()
      if (active) active.publish()
    }
    return id
  }

  /**
   * Reusable native Bold/Italic controller attached to either the home composer
   * or an X /compose/post dialog textarea.
   */
  function createRichTextController(el, { idPrefix = 'xw', onInputChange } = {}) {
    let text = el.value || ''
    let spans = []
    let typingStyle = null
    let lastSelectionKey = ''
    let overlayEl = null
    let overlayObserver = null
    let paintingOverlay = false
    let suppressInputDiff = false

    const modHint = isMac ? '⌘' : 'Ctrl+'
    const boldBtn = document.createElement('button')
    boldBtn.id = idPrefix + '-bold'
    boldBtn.className = 'xw-fmt-btn xw-fmt-bold'
    boldBtn.type = 'button'
    boldBtn.textContent = 'B'
    boldBtn.title = `Bold (${modHint}B)`
    boldBtn.setAttribute('aria-label', `Bold (${modHint}B)`)
    boldBtn.setAttribute('aria-pressed', 'false')
    boldBtn.onmousedown = e => e.preventDefault()
    boldBtn.onclick = () => applyFormat('bold')

    const italicBtn = document.createElement('button')
    italicBtn.id = idPrefix + '-italic'
    italicBtn.className = 'xw-fmt-btn xw-fmt-italic'
    italicBtn.type = 'button'
    italicBtn.textContent = 'I'
    italicBtn.title = `Italic (${modHint}I)`
    italicBtn.setAttribute('aria-label', `Italic (${modHint}I)`)
    italicBtn.setAttribute('aria-pressed', 'false')
    italicBtn.onmousedown = e => e.preventDefault()
    italicBtn.onclick = () => applyFormat('italic')

    function publish() {
      publishRichtextState(text, spans)
    }

    function repaintOverlay() {
      const nextOverlay = xAdapter.findComposerOverlay(el)
      if (nextOverlay !== overlayEl) {
        overlayObserver?.disconnect()
        overlayObserver = null
        overlayEl = nextOverlay
        if (overlayEl) {
          overlayObserver = new MutationObserver(() => {
            if (paintingOverlay || !spans.length) return
            repaintOverlay()
          })
          overlayObserver.observe(overlayEl, { childList: true })
        }
      }
      if (!overlayEl) return
      paintingOverlay = true
      try {
        richtext.applySpansToOverlay(overlayEl, text, spans)
        el.toggleAttribute('xw-rt-overlay', spans.length > 0)
      } finally {
        paintingOverlay = false
      }
    }

    function updateButtons() {
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? start
      const active = richtext.getSelectionFormats(spans, el.value, start, end, typingStyle)
      boldBtn.setAttribute('aria-pressed', String(active.bold))
      italicBtn.setAttribute('aria-pressed', String(active.italic))
    }

    function handleSelectionUpdate() {
      if (document.activeElement !== el) return
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? start
      const key = start + ':' + end
      if (key !== lastSelectionKey) {
        lastSelectionKey = key
        typingStyle = null
      }
      updateButtons()
    }

    function applyFormat(style) {
      el.focus()
      const currentVal = el.value
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? start
      lastSelectionKey = start + ':' + end

      if (currentVal !== text) {
        spans = richtext.adjustSpansForTextDiff(text, currentVal, spans, { cursorAfter: start })
        text = currentVal
      }

      if (start === end) {
        const current = richtext.getSelectionFormats(spans, text, start, end, typingStyle)
        typingStyle = { ...current, [style]: !current[style] }
      } else {
        typingStyle = null
        spans = richtext.toggleFormat(spans, text, start, end, style)
        repaintOverlay()
        publish()
        if (spans.length && !noteTweetQueryId) ensureNoteTweetQueryId()
      }
      updateButtons()
    }

    function onInput() {
      if (!suppressInputDiff) {
        const nextText = el.value
        spans = richtext.adjustSpansForTextDiff(text, nextText, spans, {
          cursorAfter: el.selectionStart,
          typingStyle,
        })
        text = nextText
        lastSelectionKey = (el.selectionStart ?? 0) + ':' + (el.selectionEnd ?? 0)
        if (!nextText) typingStyle = null
        repaintOverlay()
        updateButtons()
        publish()
        if (spans.length && !noteTweetQueryId) ensureNoteTweetQueryId()
      }
      onInputChange?.()
    }

    function setTextAndSpans(nextText, nextSpans = []) {
      suppressInputDiff = true
      try {
        xAdapter.setTextareaValue(el, nextText)
      } finally {
        suppressInputDiff = false
      }
      text = nextText
      spans = richtext.normalizeSpans(nextSpans, nextText)
      typingStyle = null
      lastSelectionKey = (el.selectionStart ?? 0) + ':' + (el.selectionEnd ?? 0)
      repaintOverlay()
      updateButtons()
      publish()
      if (spans.length && !noteTweetQueryId) ensureNoteTweetQueryId()
    }

    function clearFormatting() {
      spans = []
      typingStyle = null
      repaintOverlay()
      updateButtons()
      publish()
    }

    function destroy() {
      overlayObserver?.disconnect()
      overlayObserver = null
      el.removeEventListener('input', onInput)
      el.removeEventListener('keyup', handleSelectionUpdate)
      el.removeEventListener('mouseup', handleSelectionUpdate)
      el.removeEventListener('focus', handleSelectionUpdate)
      el.removeAttribute('xw-rt-overlay')
      boldBtn.remove()
      italicBtn.remove()
    }

    el.addEventListener('input', onInput)
    el.addEventListener('keyup', handleSelectionUpdate)
    el.addEventListener('mouseup', handleSelectionUpdate)
    el.addEventListener('focus', handleSelectionUpdate)

    repaintOverlay()
    updateButtons()

    return {
      el,
      boldBtn,
      italicBtn,
      getText: () => text,
      getSpans: () => spans,
      getRichtextOptions: () => richtext.toRichtextOptions(spans, text),
      applyFormat,
      handleSelectionUpdate,
      setTextAndSpans,
      clearFormatting,
      repaintOverlay,
      updateButtons,
      publish,
      destroy,
    }
  }

  function updateNextSlotLabel() {
    const { times } = store.snapshot()
    const occupied = store.getOccupiedSlots()
    const next = schedule.nextSlot(times, occupied)
    ui.renderNext(next, schedule.formatSlotLabel)
    if (queueBtn) {
      queueBtn.title = next ? 'Queue for ' + schedule.formatSlotLabel(next) + ' (±2m)' : 'Set daily posting times'
    }
  }

  function renderQueueSection() {
    const { times } = store.snapshot()
    const pending = store.getPendingSlots()
    updateNextSlotLabel()
    ui.renderQueue(times, pending, schedule.formatSlotLabel)
  }

  function renderScheduledSection() {
    ui.renderScheduled(store.snapshot().scheduled, {
      formatTime: schedule.formatScheduledTime,
      getHref: routes.scheduledPostPath,
      activeId: editingScheduled?.id || null,
      loading: scheduledLoading,
      error: scheduledError,
    })
  }

  function refreshScheduledPosts({ force = false, forceRediscover = false } = {}) {
    if (!account || store.snapshot().loadedAccount !== account) return Promise.resolve(false)
    if (!force && lastScheduledFetchAt && Date.now() - lastScheduledFetchAt < 30_000) {
      return Promise.resolve(false)
    }
    if (scheduledFetchPromise) {
      if (force) scheduledRefetchQueued = true
      return scheduledFetchPromise
    }

    const targetAccount = account
    const fetchStartedAt = Date.now()
    scheduledLoading = true
    scheduledError = false
    renderScheduledSection()

    scheduledFetchPromise = (async () => {
      try {
        const items = await xAdapter.fetchScheduledPosts({ forceRediscover })
        if (targetAccount !== account) return false
        if (items === null) {
          // If the composer has not finished loading X's chunks yet, wait for mountComposer to retry.
          scheduledError = Boolean(editor?.isConnected)
          return false
        }
        lastScheduledFetchAt = Date.now()
        scheduledError = false
        const previousScheduled = store.snapshot().scheduled
        const changed = !xAdapter.scheduledPostsEqual(previousScheduled, items)
        if (changed) {
          await store.saveScheduled(items)
        }
        await store.reconcileSlots(items, { previousScheduled, fetchStartedAt })
        return changed
      } catch {
        if (targetAccount === account) scheduledError = true
        return false
      } finally {
        scheduledLoading = false
        scheduledFetchPromise = null
        if (targetAccount === account) renderScheduledSection()
        if (scheduledRefetchQueued) {
          scheduledRefetchQueued = false
          refreshScheduledPosts({ force: true })
        }
      }
    })()

    return scheduledFetchPromise
  }

  function schedulePostRefreshAfterSubmit() {
    clearTimeout(scheduledSubmitTimer)
    clearTimeout(scheduledFollowupTimer)
    scheduledSubmitTimer = setTimeout(async () => {
      const changed = await refreshScheduledPosts({ force: true })
      if (!changed) {
        scheduledFollowupTimer = setTimeout(() => {
          refreshScheduledPosts({ force: true })
        }, 2500)
      }
    }, 1500)
  }

  function updateSaveButtonState() {
    if (!saveBtn || !editor) return
    saveBtn.disabled = !account || !editor.value.trim()
    if (updateBtn && editingScheduled) {
      updateBtn.disabled = savingScheduled || (!editor.value.trim() && !editingScheduled.mediaIds?.length)
    }
    if (!editor.value && !editingScheduled) activeDraftId = undefined
  }

  function exitScheduledEditMode({ clearText = false } = {}) {
    if (!editingScheduled) return
    editingScheduled = null
    savingScheduled = false
    editBar?.remove()
    editBar = editTimeInput = null
    updateBtn?.remove()
    updateBtn = null
    form?.removeAttribute('xw-editing-scheduled')
    if (clearText && homeRt && editor) {
      homeRt.setTextAndSpans('', [])
    }
    renderScheduledSection()
    ensureComposerButtons()
    updateSaveButtonState()
  }

  async function saveScheduledEdit() {
    if (!editingScheduled || !editor || !homeRt || savingScheduled) return
    const text = editor.value
    if (!text.trim() && !editingScheduled.mediaIds?.length) {
      ui.notify('Write a post first.')
      return
    }
    const parsedTime = editTimeInput ? schedule.parseDatetimeLocalValue(editTimeInput.value) : null
    const executeAt = parsedTime ?? editingScheduled.executeAt
    const nowMs = Date.now()
    const maxDate = new Date(nowMs)
    maxDate.setMonth(maxDate.getMonth() + MAX_SCHEDULE_MONTHS)
    if (!executeAt || executeAt <= nowMs + 60_000) {
      ui.notify('Choose a scheduled time in the future.')
      return
    }
    if (executeAt > +maxDate) {
      ui.notify('You cannot schedule more than 18 months ahead.')
      return
    }

    const target = editingScheduled
    const spans = homeRt.getSpans()
    savingScheduled = true
    if (updateBtn) {
      updateBtn.disabled = true
      updateBtn.textContent = 'Saving…'
    }
    try {
      await xAdapter.updateScheduledPost({
        id: target.id,
        text,
        executeAt,
        richtextOptions: homeRt.getRichtextOptions(),
        mediaIds: target.mediaIds || null,
        attachmentUrl: target.attachmentUrl || null,
      })
      const updatedItem = { ...target, text, executeAt }
      if (spans.length) updatedItem.spans = spans
      else delete updatedItem.spans
      const nextScheduled = store.snapshot().scheduled
        .map(item => (item.id === target.id ? updatedItem : item))
        .toSorted((a, b) => {
          if (a.executeAt !== null && b.executeAt !== null && a.executeAt !== b.executeAt) return a.executeAt - b.executeAt
          if (a.executeAt !== null && b.executeAt === null) return -1
          if (a.executeAt === null && b.executeAt !== null) return 1
          return a.id.localeCompare(b.id)
        })
      await store.saveScheduled(nextScheduled)
      if (target.executeAt && target.executeAt !== executeAt) {
        await store.releaseMatchingSlots(target.executeAt, { keepScheduled: nextScheduled })
      }
      ui.notify('Scheduled post updated')
      exitScheduledEditMode({ clearText: true })
      refreshScheduledPosts({ force: true })
    } catch (error) {
      ui.notify(error?.message || 'Could not update scheduled post')
      savingScheduled = false
      if (updateBtn) {
        updateBtn.disabled = false
        updateBtn.textContent = 'Update'
      }
    }
  }

  async function deleteScheduledEdit() {
    if (!editingScheduled || savingScheduled) return
    if (!confirm('Delete this scheduled post on X?')) return
    const target = editingScheduled
    savingScheduled = true
    if (updateBtn) updateBtn.disabled = true
    try {
      await xAdapter.deleteScheduledPost({ id: target.id })
      const remaining = store.snapshot().scheduled.filter(item => item.id !== target.id)
      await store.saveScheduled(remaining)
      await store.releaseMatchingSlots(target.executeAt, { keepScheduled: remaining })
      ui.notify('Scheduled post deleted')
      exitScheduledEditMode({ clearText: true })
      refreshScheduledPosts({ force: true })
    } catch (error) {
      ui.notify(error?.message || 'Could not delete scheduled post')
      savingScheduled = false
      if (updateBtn) updateBtn.disabled = false
    }
  }

  function mountScheduledEditUI(item) {
    if (!form) return
    editBar?.remove()
    updateBtn?.remove()

    editBar = document.createElement('div')
    editBar.id = 'xw-edit-bar'

    const label = document.createElement('span')
    label.className = 'xw-edit-label'
    label.textContent = item.hasMedia ? 'Editing scheduled post (media preserved)' : 'Editing scheduled post'

    editTimeInput = document.createElement('input')
    editTimeInput.id = 'xw-edit-time'
    editTimeInput.type = 'datetime-local'
    editTimeInput.setAttribute('aria-label', 'Scheduled date and time')
    editTimeInput.value = schedule.toDatetimeLocalValue(item.executeAt)

    const cancelBtn = document.createElement('button')
    cancelBtn.id = 'xw-edit-cancel'
    cancelBtn.type = 'button'
    cancelBtn.textContent = 'Cancel'
    cancelBtn.onclick = () => exitScheduledEditMode({ clearText: true })

    const deleteBtn = document.createElement('button')
    deleteBtn.id = 'xw-edit-delete'
    deleteBtn.type = 'button'
    deleteBtn.textContent = 'Delete'
    deleteBtn.onclick = deleteScheduledEdit

    editBar.append(label, editTimeInput, cancelBtn, deleteBtn)
    form.prepend(editBar)

    updateBtn = document.createElement('button')
    updateBtn.id = 'xw-update'
    updateBtn.type = 'button'
    updateBtn.textContent = 'Update'
    updateBtn.onclick = saveScheduledEdit

    form.setAttribute('xw-editing-scheduled', '')
    ensureComposerButtons()
  }

  function openScheduledPost(item) {
    if (!item) return false
    // Media-only unformatted scheduled posts open in X's /compose/post dialog (with B/I mounted there too)
    // so the user can view/edit/remove attached media. Formatted posts and text-only scheduled posts
    // open directly in X Writer's home composer.
    if (item.hasMedia && !item.spans?.length) return false

    if (!editor || !form || !homeRt) return false
    if (xAdapter.hasAttachmentsOrPoll(form)) {
      ui.notify('Remove attachments or polls before editing a scheduled post')
      return true
    }
    if (
      editor.value &&
      (!editingScheduled || editingScheduled.id !== item.id) &&
      editor.value !== item.text &&
      !confirm('Replace the current text with this scheduled post?')
    ) {
      return true
    }

    editingScheduled = item
    activeDraftId = undefined
    prepared = null
    homeRt.setTextAndSpans(item.text, item.spans || [])
    mountScheduledEditUI(item)
    renderScheduledSection()
    updateSaveButtonState()
    if (innerWidth < 800) ui.setCollapsed(true)
    editor.focus()
    return true
  }

  function loadDraft(item) {
    if (!editor || !homeRt) return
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
    if (editingScheduled) exitScheduledEditMode({ clearText: false })
    homeRt.setTextAndSpans(item.text, item.spans || [])
    activeDraftId = item.id
    updateSaveButtonState()
    if (innerWidth < 800) ui.setCollapsed(true)
  }

  async function saveDraft() {
    if (!account || !editor?.value.trim() || !homeRt) return
    activeDraftId ||= crypto.randomUUID()
    try {
      await store.saveDraft(activeDraftId, editor.value, homeRt.getSpans())
      ui.notify('Text draft saved on this device')
    } catch {
      ui.notify('Could not save this draft')
    }
  }

  async function enqueuePost() {
    if (busy || !account || editingScheduled) return
    const { times } = store.snapshot()
    const occupied = store.getOccupiedSlots()
    const baseDate = schedule.nextSlot(times, occupied)
    if (!baseDate) {
      ui.openQueueSettings()
      return
    }
    if (!editor?.value.trim()) return ui.notify('Write a post first.')
    if (schedule.scheduledLabel(form)) return ui.notify('Remove the current schedule first.')
    const date = schedule.applyJitter(baseDate, { used: occupied })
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
    if (editingScheduled && event.type === 'keydown' && (event.metaKey || event.ctrlKey) && event.key === 'Enter' && form?.contains(event.target)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      saveScheduledEdit()
      return
    }
    if (!xAdapter.isSubmissionEvent(event, form)) return
    const activeSchedule = schedule.scheduledLabel(form)
    if (prepared) {
      const { owner, stamp, selection } = prepared
      if (owner === account && activeSchedule === selection) {
        if (store.isSlotReserved(stamp)) {
          event.preventDefault()
          event.stopImmediatePropagation()
          ui.notify('This time is reserved. Choose another time.')
          return
        }
        store.reserveSlot(owner, stamp)
        prepared = null
      }
    }
    if (activeSchedule) schedulePostRefreshAfterSubmit()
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
    editBar?.remove()
    updateBtn?.remove()
    homeRt?.destroy()
    queueBtn?.remove()
    saveBtn?.remove()
    form?.removeAttribute('xw-editing-scheduled')
    prepared = null
    editingScheduled = null
    savingScheduled = false
    editBar = editTimeInput = updateBtn = null
    homeRt = null
    form = editor = saveBtn = queueBtn = activeDraftId = undefined
    publishRichtextState('', [])
  }

  function ensureComposerButtons() {
    if (!form || !homeRt || !saveBtn || !queueBtn) return false
    const post = xAdapter.findPostButton(form)
    if (!post) return false
    const { boldBtn, italicBtn } = homeRt
    const desired = editingScheduled && updateBtn
      ? [boldBtn, italicBtn, updateBtn, queueBtn, saveBtn]
      : [boldBtn, italicBtn, queueBtn, saveBtn]
    let needsInsert = !saveBtn.isConnected || !boldBtn.isConnected || !italicBtn.isConnected || (editingScheduled && updateBtn && !updateBtn.isConnected)
    if (!needsInsert) {
      let cur = desired[0]
      for (let i = 1; i < desired.length; i++) {
        if (cur.nextSibling !== desired[i]) { needsInsert = true; break }
        cur = desired[i]
      }
      if (cur.nextSibling !== post) needsInsert = true
    }
    if (needsInsert) {
      post.setAttribute('xw-post', '')
      post.parentElement?.setAttribute('xw-post-bar', '')
      post.before(...desired)
    }
    if (!toolbarObserver && post.parentElement) {
      toolbarObserver = new MutationObserver(() => {
        if (!form?.isConnected) return
        ensureComposerButtons()
      })
      toolbarObserver.observe(post.parentElement, { childList: true })
    }
    updateSaveButtonState()
    homeRt.updateButtons()
    return true
  }

  function mountComposer(el) {
    resetComposer()
    editor = el
    form = el.closest('form')
    if (!form) return

    xAdapter.markComposerPath(form)
    el.placeholder = 'Write a post...'

    homeRt = createRichTextController(el, {
      idPrefix: 'xw',
      onInputChange: updateSaveButtonState,
    })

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
    ensureComposerButtons()
    ensureNoteTweetQueryId()
    if (account && !lastScheduledFetchAt) refreshScheduledPosts({ force: true })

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

  function resetDialogComposer() {
    dialogToolbarObserver?.disconnect()
    dialogToolbarObserver = null
    dialogRt?.destroy()
    dialogRt = null
    dialogForm = null
    dialogEditor = null
    if (homeRt && editor?.isConnected) homeRt.publish()
    else publishRichtextState('', [])
  }

  function ensureDialogButtons() {
    if (!dialogForm || !dialogRt) return false
    const post = xAdapter.findPostButton(dialogForm)
    if (!post) return false
    const { boldBtn, italicBtn } = dialogRt
    if (italicBtn.nextSibling !== post || boldBtn.nextSibling !== italicBtn || !boldBtn.isConnected) {
      post.before(boldBtn, italicBtn)
    }
    if (!dialogToolbarObserver && post.parentElement) {
      dialogToolbarObserver = new MutationObserver(() => {
        if (!dialogForm?.isConnected) {
          resetDialogComposer()
          return
        }
        ensureDialogButtons()
      })
      dialogToolbarObserver.observe(post.parentElement, { childList: true })
    }
    dialogRt.updateButtons()
    return true
  }

  function mountDialogComposer(el) {
    resetDialogComposer()
    dialogEditor = el
    dialogForm = el.closest('form')
    if (!dialogForm) return
    dialogRt = createRichTextController(el, { idPrefix: 'xw-dlg' })
    ensureDialogButtons()
    ensureNoteTweetQueryId()
  }

  async function syncAccount() {
    const found = xAdapter.findAccountHandle(document)
    if (!found || found.account === account) return
    account = found.account
    activeDraftId = undefined
    lastScheduledFetchAt = 0
    scheduledError = false
    ui.setProfileHref(found.href)
    const state = await store.loadAccount(account)
    if (state.loadedAccount !== account) return
    renderQueueSection()
    renderScheduledSection()
    ui.renderDrafts(state.drafts)
    ui.renderPosts(state.posts)
    updateSaveButtonState()
    collectPostsIfProfile()
    refreshScheduledPosts({ force: true })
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
    const returnedFromCompose = wasComposing && writing
    wasComposing = thread

    root.toggleAttribute('xw-home', writing || thread)
    root.toggleAttribute('xw-thread', thread)
    ui.setVisibility({
      home: writing,
      backdrop: writing || thread,
      back: !writing && !thread && Boolean(account),
    })

    if (returnedFromCompose && account) {
      refreshScheduledPosts({ force: true })
    }

    if (thread) {
      disconnectProfileObserver()
      const dlgEl = xAdapter.findDialogComposerTextarea(document)
      let dialogMounted = false
      if (dlgEl) {
        if (dlgEl !== dialogEditor) {
          mountDialogComposer(dlgEl)
          dialogMounted = Boolean(dialogRt?.boldBtn?.isConnected && dialogRt?.italicBtn?.isConnected)
        } else {
          dialogMounted = ensureDialogButtons()
        }
      } else if (dialogEditor) {
        resetDialogComposer()
      }
      setBootObserverActive(!account || !dialogMounted)
      return
    }

    if (dialogEditor) resetDialogComposer()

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
      buttonsMounted = Boolean(homeRt?.boldBtn?.isConnected && homeRt?.italicBtn?.isConnected && saveBtn?.isConnected && queueBtn?.isConnected)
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
    const { queueChanged, draftsChanged, postsChanged, scheduledChanged } = store.applyChanges(changes)
    const state = store.snapshot()
    if (queueChanged || scheduledChanged) renderQueueSection()
    if (scheduledChanged) renderScheduledSection()
    if (draftsChanged) ui.renderDrafts(state.drafts)
    if (postsChanged) ui.renderPosts(state.posts)
  })

  // Reserve queued slots on BOTH button click AND Cmd/Ctrl+Enter submission.
  document.addEventListener('click', handleSubmission, true)
  document.addEventListener('keydown', handleSubmission, true)

  // Native Bold (Cmd/Ctrl+B) and Italic (Cmd/Ctrl+I) shortcuts in capture phase (before x-web's no-op handlers).
  document.addEventListener('keydown', event => {
    if (event.isComposing) return
    const rt = activeRtController()
    if (!rt || document.activeElement !== rt.el) return
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    const key = event.key.toLowerCase()
    if (key !== 'b' && key !== 'i') return
    event.preventDefault()
    event.stopPropagation()
    rt.applyFormat(key === 'b' ? 'bold' : 'italic')
  }, true)

  document.addEventListener('selectionchange', () => {
    activeRtController()?.handleSelectionUpdate()
  })

  document.addEventListener('xw:richtext-sent', () => {
    activeRtController()?.clearFormatting()
  })

  // Observe X's own scheduled-post mutations via PerformanceObserver (zero window.fetch patching).
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const scheduledMutationObserver = new PerformanceObserver(list => {
        if (!account || savingScheduled) return
        for (const entry of list.getEntries()) {
          const op = xAdapter.extractScheduledMutationOp(entry.name)
          if (!op) continue
          clearTimeout(scheduledSubmitTimer)
          clearTimeout(scheduledFollowupTimer)
          refreshScheduledPosts({ force: true }).then(changed => {
            if (!changed && (op === 'scheduleTweetCreateMutation' || op === 'CreateScheduledTweet')) {
              scheduledFollowupTimer = setTimeout(() => {
                refreshScheduledPosts({ force: true })
              }, 2500)
            }
          })
          break
        }
      })
      scheduledMutationObserver.observe({ type: 'resource', buffered: false })
    } catch {}
  }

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

  // Refresh scheduled posts when returning to the tab (throttled to 30s).
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && routes.isHome(location.pathname) && account) {
      refreshScheduledPosts()
    }
  })

  // Lightweight time-of-day timers only (paused when tab is hidden).
  setInterval(() => {
    if (!document.hidden && routes.isHome(location.pathname)) {
      updateNextSlotLabel()
      renderScheduledSection()
      const nowMs = Date.now()
      if (
        store.snapshot().scheduled.some(item => item.executeAt && item.executeAt <= nowMs) ||
        (!scheduledError && store.hasUnconfirmedSlotOlderThan(15_000, nowMs))
      ) {
        refreshScheduledPosts({ force: true })
      }
    }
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
