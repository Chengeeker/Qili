import {readFiles} from './archive.js'
import {batches} from './batches.js'
import {derivePassword, validateNewPassword} from './password.js'
import {normalizeUsername, usernameError} from './username.js'
import {eventData, initCalendar, monthRange, node, openEvent} from './calendar.js'

const $ = id => document.getElementById(id)
const settings = $('settings')
const calendar = initCalendar(load, edit)
let state, initialSetup, currentEvent, toastTimer, updated = 0, requestId = 0

function initAppearance() {
  const dark = matchMedia('(prefers-color-scheme: dark)')
  let mode = 'auto'
  try { mode = localStorage.getItem('qili-theme') || 'auto' } catch {}
  if (!['auto','light','dark'].includes(mode)) mode = 'auto'
  function apply() {
    const night = mode === 'auto' ? dark.matches : mode === 'dark'
    document.documentElement.dataset.mode = night ? 'dark' : 'light'
    document.querySelector('meta[name=theme-color]').content = night ? '#112420' : '#f0f5ef'
    for (const button of document.querySelectorAll('[data-theme]')) {
      button.setAttribute('aria-pressed',button.dataset.theme === mode)
    }
  }
  for (const group of document.querySelectorAll('.themes')) {
    group.append($('appearance').content.cloneNode(true))
    group.onclick = event => {
      const button = event.target.closest('[data-theme]')
      if (!button) return
      mode = button.dataset.theme
      try { localStorage.setItem('qili-theme',mode) } catch {}
      apply()
    }
  }
  dark.addEventListener('change',apply)
  apply()
}
initAppearance()

async function api(path, payload) {
  const options = {cache:'no-store'}
  if (payload) Object.assign(options, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
  })
  const response = await fetch('/api/' + path, options).catch(() => {
    throw new Error('网络连接失败，请检查后重试')
  })
  if (response.status === 401 && state && path !== 'password') {
    location.reload()
    throw new Error('登录已过期，请重新登录')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || '请求失败，状态码 ' + response.status)
  return data
}

function toast(message) {
  clearTimeout(toastTimer)
  $('toast').textContent = message
  $('toast').showPopover?.()
  toastTimer = setTimeout(() => {
    $('toast').hidePopover?.()
    $('toast').textContent = ''
  }, 3200)
}

function confirmAction(question, consequence) {
  const dialog = $('confirm')
  $('question').textContent = question
  $('consequence').textContent = consequence
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'ok')
  })
}

// Block double submissions and accidental dialog dismissal during writes.
async function run(control, error, work) {
  const scope = control.closest('dialog') || control.form
  if (scope.hasAttribute('aria-busy')) return
  scope.setAttribute('aria-busy', 'true')
  error.textContent = ''
  const controls = [...scope.querySelectorAll('button:enabled,input:enabled,textarea:enabled')]
  for (const element of controls) element.disabled = true
  try {
    await work()
  } catch (err) {
    error.textContent = err.message
    error.scrollIntoView({block:'nearest'})
  } finally {
    scope.removeAttribute('aria-busy')
    for (const element of controls) element.disabled = false
  }
}

function submit(id, work, error) {
  const form = $(id)
  form.onsubmit = e => {
    e.preventDefault()
    const values = Object.fromEntries(new FormData(form))
    const button = form.querySelector('button[type=submit]')
    if (!button.disabled) run(button, error || form.querySelector('.error'), () => work(values, form))
  }
}

function show(screen) {
  for (const id of ['startup','auth','app']) $(id).hidden = id !== screen
}

function startSession(setup) {
  initialSetup = setup
  const signIn = $('sign-in')
  signIn.reset()
  $('welcome').textContent = setup ? '创建个人账号' : '登录栖历'
  $('sign-in-label').textContent = setup ? '创建账号并登录' : '登录'
  $('auth-hint').textContent = setup ? '首次使用，请通过部署时的密钥创建唯一的日历账号。' : '使用你的个人账号管理日程和手机同步。'
  for (const id of ['setup-token','repeat-password','username-hint']) $(id).hidden = !setup
  signIn.elements.token.disabled = signIn.elements.repeat.disabled = !setup
  signIn.elements.password.autocomplete = setup ? 'new-password' : 'current-password'
  signIn.elements.password.placeholder = setup ? '8～32 个字符' : '输入登录密码'
  const now = new Date()
  $('day-print').textContent = String(now.getDate()).padStart(2,'0')
  $('week-print').textContent = now.toLocaleDateString('zh-CN',{weekday:'long'})
  $('month-print').textContent = now.toLocaleDateString('zh-CN',{year:'numeric',month:'long'})
  show('auth')
}

$('reveal').onclick = () => {
  const visible = $('pass').type === 'password'
  $('pass').type = visible ? 'text' : 'password'
  $('reveal').setAttribute('aria-label',visible ? '隐藏密码' : '显示密码')
  $('reveal').querySelector('use').setAttribute('href',visible ? '#hide' : '#eye')
}

submit('sign-in', async ({token,username,password,repeat}, form) => {
  username = normalizeUsername(username)
  const invalid = usernameError(username)
  if (invalid) throw new Error(invalid)
  // Existing passwords may exceed the new limit. Never truncate them on login.
  if (initialSetup) {
    validateNewPassword(password)
    if (repeat !== password) throw new Error('两次输入的密码不一致')
  }
  const key = await derivePassword(username,password)
  await api(initialSetup ? 'setup' : 'login', {username,password:key,token:token?.trim()})
  form.reset()
  await load()
})

async function load(day = calendar.selected) {
  const sequence = ++requestId
  const {start,end} = monthRange(day)
  $('reload').disabled = true
  try {
    const data = await api('state?start=' + (+start) + '&end=' + (+end))
    if (sequence !== requestId) return
    state = data
    calendar.update(data, day)
    $('calendar-warning').hidden = true
    $('rule-warning').hidden = !(data.warnings > 0)
    $('rule-warning').textContent = data.warnings + ' 组日程的规则较复杂，网页无法完整展示。请通过 CalDAV 客户端查看。'
    show('app')
    updated = Date.now()
  } catch (error) {
    if (sequence !== requestId) return
    if (!state) return failedStartup(error)
    $('calendar-warning').hidden = false
    $('calendar-warning').querySelector('span').textContent = '日历未更新。' + error.message
    if (settings.open) toast('日历未更新，请稍后刷新')
  } finally {
    if (sequence === requestId) $('reload').disabled = false
  }
}

function failedStartup(error) {
  show('startup')
  $('startup-message').textContent = error.message
  $('retry').hidden = false
}

async function start() {
  const session = await api('session')
  if (session.username) await load()
  else startSession(session.setup)
}
$('retry').onclick = () => location.reload()
$('retry-state').onclick = $('reload').onclick = () => load()
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state && !document.querySelector('dialog[open]') && Date.now() - updated > 60000) load()
})

function edit(entry, day) {
  currentEvent = entry
  const id = entry?.calendarId || 'personal'
  openEvent(entry,day,state.calendars.find(c => c.id === id))
}

submit('event', async (_, form) => {
  const data = eventData(form,currentEvent)
  await api('event',data)
  $('editor').close()
  calendar.revealPersonal()
  await load(new Date(data.allDay ? data.start + 'T00:00:00' : data.start))
  toast('日程已保存')
})

$('delete').onclick = async () => {
  const {href,etag,recurring} = currentEvent
  const proceed = await confirmAction(recurring ? '删除整组重复日程？' : '删除这条日程？',
    recurring ? '所有日期的重复日程及其例外都会从个人日历及同步设备中移除。' : '此操作会同步到所有已连接设备，无法撤销。')
  if (!proceed) return
  run($('delete'),$('event').querySelector('.error'),async () => {
    await api('delete',{href,etag})
    $('editor').close()
    await load()
    toast('日程已删除')
  })
}

for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => button.closest('dialog').close()
}
for (const dialog of [settings,$('editor')]) {
  dialog.oncancel = e => { if (dialog.hasAttribute('aria-busy')) e.preventDefault() }
}
for (const button of document.querySelectorAll('[data-settings]')) {
  button.onclick = () => openSettings(button.dataset.settings)
}

function openSettings(tab) {
  for (const section of settings.querySelectorAll(':scope > section')) section.hidden = section.id !== tab
  for (const button of settings.querySelectorAll('[data-settings]')) {
    button.setAttribute('aria-pressed',button.dataset.settings === tab)
  }
  if (tab === 'sources') renderSources()
  if (tab === 'mobile') renderDevices()
  if (tab !== 'mobile') clearSecret()
  if (tab === 'account') {
    $('account-name').textContent = state.username
    $('password').elements.username.value = state.username
    $('zone').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone
  }
  if (!settings.open) settings.showModal()
  settings.scrollTop = 0
}

settings.onclose = () => {
  clearSecret()
  for (const form of settings.querySelectorAll('form')) form.reset()
  for (const text of settings.querySelectorAll('.error,.result')) text.textContent = ''
  resetFiles()
}

submit('password', async ({oldPassword,password,repeat},form) => {
  validateNewPassword(password)
  if (repeat !== password) throw new Error('两次输入的新密码不一致')
  await api('password',{
    oldPassword:await derivePassword(state.username,oldPassword),
    password:await derivePassword(state.username,password),
  })
  form.reset()
  toast('登录密码已更新')
})
$('logout').onclick = () => run($('logout'),$('password').querySelector('.error'),async () => {
  await api('logout',{})
  location.reload()
})

function clearSecret() {
  $('secret').textContent = ''
  $('new-password').hidden = true
  $('create-device').hidden = false
}
$('clear-secret').onclick = clearSecret

for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = async () => {
    const value = $(button.dataset.copy).textContent
    try {
      await navigator.clipboard.writeText(value)
      toast('已复制')
    } catch {
      toast('请长按或选中文字手动复制')
    }
  }
}

function renderDevices() {
  $('server').textContent = location.origin
  $('user').textContent = state.username
  $('devices').replaceChildren()
  if (!state.devices.length) $('devices').append(node('p','尚未授权设备','hint'))
  for (const device of state.devices) {
    const item = node('div','','line device')
    const info = node('div','')
    info.append(node('strong',device.name),new Date(device.created).toLocaleDateString('zh-CN') + ' 创建')
    const revoke = node('button','撤销','danger')
    revoke.onclick = async () => {
      if (!await confirmAction('撤销「' + device.name + '」的密码？','此设备将无法继续同步，已下载的日程可能仍保留在设备上。')) return
      run(revoke,$('device-error'),async () => {
        await api('revoke',{id:device.id})
        clearSecret()
        await load()
        renderDevices()
        toast('设备密码已撤销')
      })
    }
    item.append(info,revoke)
    $('devices').append(item)
  }
}

submit('create-device',async ({name},form) => {
  if (!name.trim()) throw new Error('请填写设备名称')
  const {password} = await api('devices',{name:name.trim()})
  form.reset()
  form.hidden = true
  $('secret').textContent = password
  $('new-password').hidden = false
  $('new-password').scrollIntoView({block:'nearest'})
  await load()
  renderDevices()
},$('device-error'))

function renderSources() {
  const {google,calendars} = state
  $('subscription').hidden = !google
  $('connect').hidden = !!google
  $('connect').reset()
  if (google) {
    $('last-sync').textContent = google.lastSync ? '最近同步　' + new Date(google.lastSync).toLocaleString('zh-CN') : '尚未同步'
    $('source-error').textContent = google.error || ''
  }
  $('downloads').replaceChildren()
  for (const calendar of calendars) {
    const link = node('a',calendar.name + ' · ICS')
    link.href = '/api/export?calendar=' + encodeURIComponent(calendar.id)
    link.download = calendar.id + '.ics'
    $('downloads').append(link)
  }
}

$('replace-source').onclick = () => {
  $('connect').hidden = !$('connect').hidden
  $('connect').elements.url.focus()
}

async function googleAction(path,body,message) {
  try {
    await api(path,body)
  } finally {
    await load()
    renderSources()
  }
  toast(message)
}

submit('connect',async ({url}) => {
  if (state.google && !await confirmAction('更换订阅地址？','当前订阅的日程副本将被新日历替换，Google 上的原始日程不受影响。')) return
  await googleAction('google',{url:url.trim()},'Google 日历已同步')
},$('google-error'))
$('refresh').onclick = () => run($('refresh'),$('google-error'),() => googleAction('refresh',{},'同步完成'))
$('disconnect').onclick = async () => {
  if (!await confirmAction('取消 Google 日历订阅？','栖历将移除订阅的日程副本并停止更新。Google 上的原始日程和个人日历不受影响。')) return
  run($('disconnect'),$('google-error'),() => googleAction('disconnect',{},'已取消订阅'))
}

const upload = $('import')
const files = upload.elements.file
const list = $('contents').querySelector('div')
const result = upload.querySelector('.result')
const problem = upload.querySelector('.error')
const importButton = upload.querySelector('button')
let calendars = []

function resetFiles() {
  calendars = []
  $('file-name').textContent = '拖放 ZIP 或 ICS 文件到这里'
  $('choose-file').textContent = '选择文件'
  list.replaceChildren()
  $('contents').hidden = true
  $('duplicate-note').hidden = true
  importButton.disabled = true
  problem.textContent = result.textContent = ''
}

const drop = $('drop')
drop.ondragover = event => {
  event.preventDefault()
  if (files.disabled) return
  event.dataTransfer.dropEffect = 'copy'
  drop.classList.add('dragging')
}
drop.ondragleave = event => {
  if (!drop.contains(event.relatedTarget)) drop.classList.remove('dragging')
}
drop.ondrop = event => {
  event.preventDefault()
  drop.classList.remove('dragging')
  if (files.disabled) return
  if (event.dataTransfer.files.length !== 1) {
    files.value = ''
    resetFiles()
    problem.textContent = '每次请选择一份 ZIP 压缩包或 ICS 文件'
    return
  }
  files.files = event.dataTransfer.files
  files.dispatchEvent(new Event('change'))
}
files.onchange = async () => {
  resetFiles()
  const file = files.files[0]
  if (!file) return
  $('file-name').textContent = file.name
  $('choose-file').textContent = '重新选择'
  result.textContent = '正在读取文件…'
  try {
    const data = await readFiles(file)
    if (files.files[0] !== file) return
    calendars = data
    for (const {name} of data) {
      const label = node('label','','check')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = true
      label.append(input,name)
      list.append(label)
    }
    $('contents').hidden = !/\.zip$/i.test(file.name)
    $('duplicate-note').hidden = false
    result.textContent = ''
    importButton.disabled = false
  } catch (err) {
    if (files.files[0] !== file) return
    result.textContent = ''
    problem.textContent = err.message
  }
}

submit('import', async () => {
  const selection = calendars.filter((_,i) => list.children[i].firstChild.checked)
  if (!selection.length) throw new Error('请至少选择一个日历')
  let added = 0, skipped = 0, completed = 0
  const failures = []
  for (const {name,ics} of selection) {
    const prefix = '正在导入 ' + (++completed) + ' / ' + selection.length + '　' + name
    try {
      const parts = batches(ics)
      for (const [i,part] of parts.entries()) {
        result.textContent = prefix + (parts.length > 1 ? '　分批进度 ' + (i+1) + '/' + parts.length : '')
        const stats = await api('import',{ics:part})
        added += stats.added
        skipped += stats.skipped
      }
    } catch (err) {
      failures.push(name + '：' + err.message)
    }
  }
  result.textContent = '新增 ' + added + ' 项，跳过 ' + skipped + ' 项。'
  problem.textContent = failures.length ? failures.join('\n') + '\n可重新导入，已写入的日程会自动跳过。' : ''
  if (added) calendar.revealPersonal()
  await load()
})

start().catch(failedStartup)
