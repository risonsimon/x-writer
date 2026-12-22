(() => {
  const XW = (globalThis.__XWriter ||= {})

  const icon = path =>
    `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`

  const RAIL_ICON = icon('M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M10 4v16')

  const SHADOW_TEMPLATE = `<style>
  :host{all:initial;color:#eee;font:15px -apple-system,BlinkMacSystemFont,Arial,sans-serif}
  *{box-sizing:border-box}
  button,a,summary{font:inherit;color:inherit;cursor:pointer;background:none;text-decoration:none;border:0;display:flex;align-items:center;gap:10px;padding:0 12px;height:38px;border-radius:9px}
  button:hover,a:hover,summary:hover,.active{background:#ffffff14;color:white}
  aside{position:fixed;left:0;top:0;bottom:0;background:#111;width:var(--rail);padding:9px 7px;overflow:auto;scrollbar-width:none;z-index:20}
  header{display:flex;align-items:center;margin-bottom:12px}
  header button{padding:0 10px}
  #brand{font-weight:650;font-size:19px;letter-spacing:-.7px;margin-right:auto;gap:6px}
  details{margin-top:24px}
  summary{list-style:none;color:#ccc;font-size:14px;gap:7px}
  summary::-webkit-details-marker{display:none}
  summary:after{content:'';border:solid currentColor;border-width:0 1px 1px 0;width:6px;height:6px;transform:rotate(-45deg)}
  details[open] summary:after{transform:rotate(45deg) translateY(-2px)}
  p{margin:6px 12px;color:#aaa;font-size:14px;line-height:1.5}
  input{width:100%;padding:10px;color:white;background:#222;border:1px solid #444;border-radius:9px;margin-bottom:10px}
  .row{display:flex;align-items:center}
  .row>:first-child{display:block;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:38px;flex:1;min-width:0}
  .sched-item{height:auto;padding:7px 12px;flex-direction:column;align-items:stretch;gap:2px}
  .sched-text{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;line-height:1.35}
  .sched-time{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:1.3;color:#999;font-variant-numeric:tabular-nums}
  .sched-item:hover .sched-time{color:#bbb}
  .sched-time.failed{color:#f59e8b}
  .retry{height:30px;padding:0 10px;margin:2px 12px 6px;font-size:13px;color:#ccc;background:#ffffff10;border-radius:8px;width:fit-content}
  .del{color:#aaa;font-size:18px}
  #open,#back,#chat,#notice,#loading{position:fixed;z-index:9;background:#080809df;box-shadow:0 2px 12px #0007;border:1px solid #ffffff36}
  #open,#back{top:18px;left:18px}#back{top:auto;bottom:18px}
  #chat{bottom:18px;right:20px;width:56px;height:56px;justify-content:center;border-radius:16px}
  #chat svg{width:31px;height:31px}
  #notice,#loading{left:50%;bottom:36px;transform:translateX(-50%);padding:12px 20px;border-radius:18px}
  #loading{bottom:50%;left:calc(50% + var(--rail)/2)}
  #backdrop{position:fixed;inset:var(--pad) var(--pad) var(--pad) var(--rail);z-index:-1;border-radius:17px;overflow:hidden;background:#201a18;pointer-events:none;contain:strict;transform:translateZ(0)}
  #backdrop::after{content:"";position:absolute;inset:0;background:linear-gradient(#130e0c30,#130e0c30);box-shadow:inset 0 0 0 1px #ffffff18;border-radius:inherit}
  #bg{width:100%;height:100%;object-fit:cover;display:block}
  [hidden]{display:none!important}
  </style>
  <div id="backdrop" hidden><img id="bg" alt="" decoding="sync"></div>
  <div id="home">
  <aside><header><button id="brand" title="Next background">𝕏 Writer</button>
  <button id="find" title="Search scheduled, drafts and posts">${icon('M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6')}</button>
  <button id="close" title="Hide sidebar">${RAIL_ICON}</button></header>
  <input id="search" hidden placeholder="Search scheduled, drafts and posts" type="search">
  <a class="active" id="new" href="/home">${icon('M12 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-7M9 15l1-4L19 2l3 3-9 9z')} New post</a>
  <a id="profile" href="/profile">${icon('M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21q0-7 8-7t8 7')} My profile</a>
  <details id="settings"><summary>Post queue</summary>
  <p id="next"></p><p id="zone"></p>
  <div class="row"><input type="time" aria-label="Daily posting time" id="time"><button id="addTime">Add</button></div>
  <div id="times"></div></details>
  <details open><summary>Scheduled posts</summary><div id="scheduled"></div></details>
  <details open><summary>Drafts</summary><div id="drafts"></div></details>
  <details open><summary>My posts</summary><div id="posts"></div></details>
  </aside>
  <button id="open" title="Show sidebar">${RAIL_ICON}</button>
  <a id="chat" href="/i/chat" title="Direct messages">${icon('M21 11.5a9 9 0 0 1-12 8.6L3 22l1.7-5.8A9 9 0 1 1 21 11.5Z')}</a>
  <div id="loading">Opening X editor…</div>
  </div><a id="back" href="/home">← Writer</a><div hidden id="notice"></div>`

  function createSidebar(callbacks) {
    const host = document.createElement('x-writer')
    const ui = host.attachShadow({ mode: 'closed' })
    ui.innerHTML = SHADOW_TEMPLATE
    const $ = selector => ui.querySelector(selector)

    const refs = {
      backdrop: $('#backdrop'),
      bg: $('#bg'),
      home: $('#home'),
      aside: $('aside'),
      brand: $('#brand'),
      find: $('#find'),
      close: $('#close'),
      open: $('#open'),
      search: $('#search'),
      newPost: $('#new'),
      profile: $('#profile'),
      settings: $('#settings'),
      next: $('#next'),
      zone: $('#zone'),
      time: $('#time'),
      addTime: $('#addTime'),
      times: $('#times'),
      scheduled: $('#scheduled'),
      drafts: $('#drafts'),
      posts: $('#posts'),
      chat: $('#chat'),
      loading: $('#loading'),
      back: $('#back'),
      notice: $('#notice'),
    }

    refs.zone.textContent = Intl.DateTimeFormat().resolvedOptions().timeZone

    let noticeTimer = null
    let currentScheduled = []
    let currentScheduledMeta = { formatTime: null, getHref: null, activeId: null, loading: false, error: false }
    let currentDrafts = []
    let currentPosts = []

    function setCollapsed(small) {
      document.documentElement.toggleAttribute('xw-small', small)
      refs.aside.hidden = small
      refs.open.hidden = !small
    }

    function notify(message) {
      refs.notice.hidden = false
      refs.notice.textContent = message
      clearTimeout(noticeTimer)
      noticeTimer = setTimeout(() => { refs.notice.hidden = true }, 3200)
    }

    function openQueueSettings() {
      setCollapsed(false)
      refs.settings.open = true
      refs.time.focus()
    }

    function renderNext(nextDate, formatSlotLabel) {
      refs.next.textContent = nextDate ? 'Next · ' + formatSlotLabel(nextDate) + ' (±2m)' : 'Add a daily time'
    }

    function renderQueue(times, used, formatSlotLabel) {
      const list = refs.times
      list.replaceChildren()
      const addRow = (text, description, action) => {
        const div = document.createElement('div')
        div.className = 'row'
        const name = document.createElement('span')
        name.textContent = text
        const remove = document.createElement('button')
        remove.title = description
        remove.textContent = '×'
        remove.className = 'del'
        remove.onclick = action
        div.append(name, remove)
        list.append(div)
      }
      for (const time of times) {
        addRow(time, 'Remove daily time', () => callbacks.onRemoveTime(time))
      }
      for (const stamp of used) {
        addRow(formatSlotLabel(new Date(stamp)), 'Release time in Writer', () => callbacks.onReleaseSlot(stamp))
      }
    }

    function renderList(container, items, emptyMessage) {
      const query = refs.search.value.toLowerCase()
      container.replaceChildren()
      for (const item of items) {
        if (!item.text.toLowerCase().includes(query)) continue
        const row = document.createElement('div')
        row.className = 'row'
        const link = document.createElement(item.url ? 'a' : 'button')
        link.textContent = link.title = item.text
        row.append(link)
        if (item.url) {
          link.href = item.url
        } else {
          link.onclick = () => callbacks.onLoadDraft(item)
          const remove = document.createElement('button')
          remove.className = 'del'
          remove.textContent = '×'
          remove.title = 'Delete draft'
          remove.onclick = () => callbacks.onDeleteDraft(item)
          row.append(remove)
        }
        container.append(row)
      }
      if (!container.childElementCount) {
        const p = document.createElement('p')
        p.textContent = query ? 'No matches' : emptyMessage
        container.append(p)
      }
    }

    function renderScheduled(items, { formatTime, getHref, activeId, loading = false, error = false } = {}) {
      currentScheduled = items
      currentScheduledMeta = {
        formatTime: formatTime || currentScheduledMeta.formatTime,
        getHref: getHref || currentScheduledMeta.getHref,
        activeId: activeId !== undefined ? activeId : currentScheduledMeta.activeId,
        loading,
        error,
      }
      const container = refs.scheduled
      const query = refs.search.value.toLowerCase()
      const nodes = []

      for (const item of items) {
        const preview = item.text ? item.text.replace(/\s+/g, ' ').trim() : item.hasMedia ? 'Media post' : 'Scheduled post'
        const timeLabel =
          item.executeAt && currentScheduledMeta.formatTime ? currentScheduledMeta.formatTime(item.executeAt) : ''
        const metaText = item.state === 'Failed' ? (timeLabel ? 'Failed · ' + timeLabel : 'Failed to send') : timeLabel
        if (query && !preview.toLowerCase().includes(query) && !metaText.toLowerCase().includes(query)) continue

        const link = document.createElement('a')
        link.className = item.id === currentScheduledMeta.activeId ? 'sched-item active' : 'sched-item'
        link.href = currentScheduledMeta.getHref ? currentScheduledMeta.getHref(item.id) : '/compose/post?scheduled_tweet_id=' + encodeURIComponent(item.id)
        const fullTime = item.executeAt ? new Date(item.executeAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : ''
        link.title = [fullTime, item.text || preview].filter(Boolean).join('\n')
        link.onclick = event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
          if (callbacks.onOpenScheduled?.(item)) event.preventDefault()
        }

        const textEl = document.createElement('span')
        textEl.className = 'sched-text'
        textEl.textContent = preview

        link.append(textEl)
        if (metaText) {
          const timeEl = document.createElement('span')
          timeEl.className = item.state === 'Failed' ? 'sched-time failed' : 'sched-time'
          timeEl.textContent = metaText
          link.append(timeEl)
        }
        nodes.push(link)
      }

      if (nodes.length) {
        container.replaceChildren(...nodes)
        return
      }

      const empty = document.createElement('p')
      if (query) {
        empty.textContent = 'No matches'
        container.replaceChildren(empty)
      } else if (loading) {
        empty.textContent = 'Loading scheduled posts…'
        container.replaceChildren(empty)
      } else if (error) {
        empty.textContent = 'Could not load scheduled posts'
        const retry = document.createElement('button')
        retry.className = 'retry'
        retry.type = 'button'
        retry.textContent = 'Retry'
        retry.onclick = () => callbacks.onRetryScheduled?.()
        container.replaceChildren(empty, retry)
      } else {
        empty.textContent = 'No scheduled posts'
        container.replaceChildren(empty)
      }
    }

    function renderDrafts(drafts) {
      currentDrafts = drafts
      renderList(refs.drafts, drafts, 'No drafts yet')
    }

    function renderPosts(posts) {
      currentPosts = posts
      renderList(refs.posts, posts, 'Open My profile to load posts')
    }

    function setProfileHref(href) {
      refs.profile.href = href
    }

    function setScene(url) {
      if (refs.bg.src !== url) refs.bg.src = url
    }

    function setVisibility({ home, backdrop, back, loading }) {
      refs.home.hidden = !home
      if (backdrop !== undefined) refs.backdrop.hidden = !backdrop
      refs.back.hidden = !back
      if (loading !== undefined) refs.loading.hidden = !loading
    }

    function setLoading(loading) {
      refs.loading.hidden = !loading
    }

    function ensureMounted() {
      if (!host.isConnected && document.body) document.body.append(host)
    }

    // Event wiring
    refs.brand.onclick = () => callbacks.onBrandClick()
    refs.open.onclick = () => setCollapsed(false)
    refs.close.onclick = () => setCollapsed(true)
    refs.find.onclick = () => {
      refs.search.hidden = !refs.search.hidden
      refs.search.value = ''
      refs.search.focus()
      renderScheduled(currentScheduled, currentScheduledMeta)
      renderDrafts(currentDrafts)
      renderPosts(currentPosts)
    }
    refs.search.oninput = () => {
      renderScheduled(currentScheduled, currentScheduledMeta)
      renderDrafts(currentDrafts)
      renderPosts(currentPosts)
    }
    refs.newPost.onclick = event => {
      event.preventDefault()
      callbacks.onNewPost()
    }
    refs.addTime.onclick = async () => {
      const ok = await callbacks.onAddTime(refs.time.value)
      if (ok) refs.time.value = ''
    }

    // Intercept normal left-clicks on internal X links for instant SPA navigation.
    ui.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = event.target?.closest?.('a[href]')
      if (!anchor || anchor === refs.newPost) return
      const href = anchor.getAttribute('href')
      if (href && href.startsWith('/') && callbacks.onNavigate(href)) {
        event.preventDefault()
      }
    })

    setCollapsed(innerWidth < 800)

    return {
      host,
      icon,
      ensureMounted,
      setCollapsed,
      setScene,
      notify,
      openQueueSettings,
      renderNext,
      renderQueue,
      renderScheduled,
      renderDrafts,
      renderPosts,
      setProfileHref,
      setVisibility,
      setLoading,
    }
  }

  const api = { createSidebar, icon }
  XW.sidebar = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
