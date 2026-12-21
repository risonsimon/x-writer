(() => {
  const root = document.documentElement
  const local = chrome.storage.local
  const home = () => /^\/(home\/?)?$/.test(location.pathname)
  const composing = () => /^\/compose\/(post|tweet)\/?$/.test(location.pathname)
  const blocked = () => /^\/(notifications|explore|search|i\/trends)(\/|$)/.test(location.pathname)
  root.setAttribute('xw','')
  root.toggleAttribute('xw-home',home() || composing() || blocked())
  const host = document.createElement('x-writer')
  const ui = host.attachShadow({mode:'closed'})
  const $ = selector => ui.querySelector(selector)
  const icon = path => `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
  const rail = icon('M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M10 4v16')
  ui.innerHTML = `<style>
  :host{all:initial;color:#eee;font:15px -apple-system,BlinkMacSystemFont,Arial,sans-serif}
  *{box-sizing:border-box}
  button,a,summary{font:inherit;color:inherit;cursor:pointer;background:none;text-decoration:none;border:0;display:flex;align-items:center;gap:10px;padding:0 12px;height:38px;border-radius:9px}
  button:hover,a:hover,summary:hover,.active{background:#ffffff14;color:white}
  aside{position:fixed;left:0;top:0;bottom:0;background:#111;width:var(--rail);padding:9px 7px;overflow:auto;scrollbar-width:none;z-index:20}
  header{display:flex;align-items:center;margin-bottom:12px}
  header button{padding:0 10px}
  #brand{font-weight:650;font-size:19px;letter-spacing:-.7px;margin-right:auto;gap:6px}
  small{font-size:13px;font-weight:400;color:#bbb}
  details{margin-top:24px}
  summary{list-style:none;color:#ccc;font-size:14px;gap:7px}
  summary::-webkit-details-marker{display:none}
  summary:after{content:'';border:solid currentColor;border-width:0 1px 1px 0;width:6px;height:6px;transform:rotate(-45deg)}
  details[open] summary:after{transform:rotate(45deg) translateY(-2px)}
  p{margin:6px 12px;color:#aaa;font-size:14px;line-height:1.5}
  input{width:100%;padding:10px;color:white;background:#222;border:1px solid #444;border-radius:9px;margin-bottom:10px}
  .row{display:flex;align-items:center}
  .row>:first-child{display:block;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:38px;flex:1;min-width:0}
  .del{color:#aaa;font-size:18px}
  #open,#back,#chat,#notice,#loading{position:fixed;z-index:9;background:#080809df;box-shadow:0 2px 12px #0007;border:1px solid #ffffff36}
  #open,#back{top:18px;left:18px}#back{top:auto;bottom:18px}
  #chat{bottom:18px;right:20px;width:56px;height:56px;justify-content:center;border-radius:16px}
  #chat svg{width:31px;height:31px}
  #notice,#loading{left:50%;bottom:36px;transform:translateX(-50%);padding:12px 20px;border-radius:18px}
  #loading{bottom:50%;left:calc(50% + var(--rail)/2)}
  [hidden]{display:none!important}
  </style>
  <div id="home">
  <aside><header><button id="brand" title="Next background">𝕏 Writer <small>⌄</small></button>
  <button id="find" title="Search drafts and posts">${icon('M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6')}</button>
  <button id="close" title="Hide sidebar">${rail}</button></header>
  <input hidden placeholder="Search drafts and posts" type="search">
  <a class="active" id="new" href="/home">${icon('M12 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-7M9 15l1-4L19 2l3 3-9 9z')} New post</a>
  <a id="profile" href="/profile">${icon('M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21q0-7 8-7t8 7')} My profile</a>
  <details open><summary>Drafts</summary><div id="drafts"></div></details>
  <details open><summary>My posts</summary><div id="posts"></div></details>
  </aside>
  <button id="open" title="Show sidebar">${rail}</button>
  <a id="chat" href="/i/chat" title="Direct messages">${icon('M21 11.5a9 9 0 0 1-12 8.6L3 22l1.7-5.8A9 9 0 1 1 21 11.5Z')}</a>
  <div id="loading">Opening X editor…</div>
  </div><a id="back" href="/home">← Writer</a><div hidden id="notice"></div>`
  let scene = 0, timer, account, form, editor, save, active, drafts = [], posts = []
  function background(index) {
    scene = index % 4
    root.style.setProperty('--scene', 'url("' + chrome.runtime.getURL('scenes/'+scene+'.jpg') + '")')
  }
  background(0)
  $('#brand').onclick = () => background(scene+1)
  setInterval(() => { if(home() && !document.hidden) background(scene+1) },600000)
  function sidebar(small) {
    root.toggleAttribute('xw-small',small)
    $('aside').hidden = small
    $('#open').hidden = !small
  }
  sidebar(innerWidth < 800)
  $('#open').onclick = () => sidebar(false)
  $('#close').onclick = () => sidebar(true)
  $('#find').onclick = () => {
    $('input').hidden = !$('input').hidden
    $('input').value = ''
    $('input').focus()
    render()
  }
  $('input').oninput = render
  function notify(message) {
    $('#notice').hidden = false
    $('#notice').textContent = message
    clearTimeout(timer)
    timer = setTimeout(()=>$('#notice').hidden=true,3200)
  }
  function load(item) {
    if (!editor) return
    if (form.querySelector('input[type=file]')?.files?.length || form.querySelector('button[aria-label*="Remove media"],button[aria-label*="Remove poll"]')) {
      notify('Remove attachments or polls before changing drafts')
      return
    }
    if (editor.value && editor.value !== item.text && !confirm('Replace the current text? Attachments and schedule settings will stay in the editor.')) return
    editor.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,item.text)
    editor.dispatchEvent(new Event('input',{bubbles:true}))
    active = item.id
    if(innerWidth<800) sidebar(true)
  }
  $('#new').onclick = e => { e.preventDefault(); load({text:''}) }
  function render() {
    const query = $('input').value.toLowerCase()
    for (const [id,items] of [['drafts',drafts],['posts',posts]]) {
      const list = $('#'+id)
      list.replaceChildren()
      for (const item of items) {
        if (!item.text.toLowerCase().includes(query)) continue
        const row = document.createElement('div')
        row.className = 'row'
        const link = document.createElement(item.url?'a':'button')
        link.textContent = link.title = item.text
        row.append(link)
        if (item.url) link.href = item.url
        else {
          link.onclick = () => load(item)
          const remove = document.createElement('button')
          remove.className = 'del'
          remove.textContent = '×'
          remove.title = 'Delete draft'
          remove.onclick = async () => {
            if (!confirm('Delete this saved draft?')) return
            await local.remove(account+':draft:'+item.id)
            if (active===item.id) active = undefined
          }
          row.append(remove)
        }
        list.append(row)
      }
      if (!list.childElementCount) {
        const p = document.createElement('p')
        p.textContent = query?'No matches':id==='posts'?'Open My profile to load posts':'No drafts yet'
        list.append(p)
      }
    }
  }
  async function refresh() {
    const data = await local.get(null)
    drafts = Object.keys(data).filter(key=>key.startsWith(account+':draft:')).map(key=>data[key]).sort((a,b)=>b.time-a.time)
    posts = data[account+':posts'] || []
    render()
  }
  chrome.storage.onChanged.addListener(refresh)
  async function saveDraft() {
    if (!account || !editor.value.trim()) return
    active ||= crypto.randomUUID()
    try {
      await local.set({[account+':draft:'+active]:{id:active,text:editor.value,time:Date.now()}})
      notify('Text draft saved on this device')
    } catch { notify('Could not save this draft') }
  }
  function collect() {
    const found = []
    for (const article of document.querySelectorAll('article')) {
      const url = article.querySelector('a[href*="/status/"]')?.pathname
      if (!url?.toLowerCase().startsWith(account+'/status/')) continue
      const text = article.querySelector('[data-testid=tweetText],div[dir=auto].font-normal.text-body')?.textContent
      if (url && text) found.push({url:url.split('/').slice(0,4).join('/'),text})
    }
    if (!found.length) return
    const next = [...new Map([...posts,...found].map(p=>[p.url,p])).values()]
      .sort((a,b)=>b.url.split('/')[3].localeCompare(a.url.split('/')[3])).slice(0,40)
    if (JSON.stringify(next)!==JSON.stringify(posts)) {
      posts = next
      local.set({[account+':posts']:posts})
    }
  }
  function reset() {
    document.querySelectorAll('[xw-path]').forEach(n=>n.removeAttribute('xw-path'))
    form?.removeAttribute('xw-form')
    save?.remove()
    form = editor = active = undefined
  }
  function mount(el) {
    reset()
    editor = el
    form = el.closest('form')
    form.setAttribute('xw-form','')
    for(let n=form.parentElement;n && n!==document.body;n=n.parentElement) n.setAttribute('xw-path','')
    el.placeholder = 'Write a post...'
    save = document.createElement('button')
    save.id = 'xw-save'
    save.type = 'button'
    save.title = 'Save draft (text only)'
    save.innerHTML = icon('M5 3h14v18l-7-5-7 5z')+'<span>Save draft</span>'
    save.onclick = saveDraft
    el.addEventListener('input',()=>{
      if(el!==editor) return
      if(!el.value) active=undefined
      save.disabled = !account || !el.value.trim()
    })
  }
  function update() {
    if (!document.body) return
    if (blocked()) { location.replace('/home'); return }
    const profile = document.querySelector('nav a[aria-label="Profile"],a[data-testid=AppTabBar_Profile_Link]')
    if (profile && profile.pathname.toLowerCase()!==account) {
      account = profile.pathname.toLowerCase()
      active = undefined
      $('#profile').href = profile.pathname
      refresh()
    }
    const writing = home() && !document.querySelector('a[href="/login"],a[href="/i/flow/login"]')
    // X moves the home editor into a separate dialog for threads.
    const thread = composing()
    root.toggleAttribute('xw-home',writing || thread)
    root.toggleAttribute('xw-thread',thread)
    $('#home').hidden = !writing
    $('#back').hidden = writing || thread || !account
    if (!host.isConnected) document.body.append(host)
    if (thread) return
    if (!writing) {
      if(form) reset()
      if(location.pathname.toLowerCase()===account) collect()
      return
    }
    const el = document.querySelector('main form textarea[aria-multiline=true]')
    $('#loading').hidden = !!el
    if(!el) return
    if(el!==editor) mount(el)
    const post = [...form.querySelectorAll('button:not([aria-label]):not(#xw-save)')].at(-1)
    if(post && (save.nextSibling!==post || !save.isConnected)) {
      post.setAttribute('xw-post','')
      post.before(save)
    }
    save.disabled = !account || !editor.value.trim()
    if(!editor.value) active=undefined
  }
  // Keep the editor concealed while X creates the dialog and updates history.
  document.addEventListener('click', event => {
    if (home() && event.target.closest?.('[aria-label="Add another post"]')) {
      root.setAttribute('xw-thread','')
    }
  },true)
  let pending = false
  new MutationObserver(()=>{
    if(!pending) {
      pending=true
      requestAnimationFrame(()=>{pending=false;update()})
    }
  }).observe(root,{childList:true,subtree:true})
  setInterval(update,1000)
  update()
})()
