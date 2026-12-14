const weeks = '一二三四五六日'
const pad = n => String(n).padStart(2, '0')
const dateKey = d => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
const clock = d => pad(d.getHours()) + ':' + pad(d.getMinutes())
const offset = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const dayOf = key => new Date(key + 'T00:00:00')
const monthStart = (d, n = 0) => new Date(d.getFullYear(), d.getMonth() + n, 1)
const weekday = d => (d.getDay() + 6) % 7
const short = d => (d.getMonth() + 1) + '月' + d.getDate() + '日'
const $ = id => document.getElementById(id)

export function node(tag, value, className = '') {
  const el = document.createElement(tag)
  el.textContent = value
  el.className = className
  return el
}

// Use local midnights throughout, including months with daylight-saving changes.
export function monthRange(month) {
  const first = monthStart(month)
  const next = monthStart(month, 1)
  const start = offset(first, -weekday(first))
  const end = offset(next, (7 - weekday(next)) % 7)
  return {start, end}
}

export function onDay(event, day) {
  const start = event.allDay ? dayOf(event.start) : new Date(event.start)
  const end = event.allDay ? dayOf(event.end) : new Date(event.end)
  return start < offset(day, 1) && (end > day || start >= day)
}

function when(event) {
  if (event.allDay) {
    const first = dayOf(event.start)
    const last = offset(dayOf(event.end), -1)
    return '全天' + (+first < +last ? ' · ' + short(first) + ' – ' + short(last) : '')
  }
  const first = new Date(event.start)
  const last = new Date(event.end)
  if (+first === +last) return clock(first)
  if (dateKey(first) === dateKey(last)) return clock(first) + ' – ' + clock(last)
  return short(first) + ' ' + clock(first) + ' – ' + short(last) + ' ' + clock(last)
}

export function initCalendar(load, edit) {
  let selected = offset(new Date(), 0)
  let month = monthStart(selected)
  let state
  const excluded = new Set()
  const weekdays = $('weekdays')
  for (const day of weeks) weekdays.append(node('span', '周' + day))

  function render() {
    const today = dateKey(new Date())
    const {start, end} = monthRange(month)
    const visible = state.events.filter(e => !excluded.has(e.calendarId))
      .sort((a,b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start))
    $('month').replaceChildren(node('span',month.getFullYear() + '年'),node('b',(month.getMonth() + 1) + '月'))
    $('grid').replaceChildren()
    $('grid').style.setProperty('--weeks', Math.round((end - start) / (7 * 86400000)))
    const counts = new Map()
    for (let day = start; day < end; day = offset(day, 1)) {
      const key = dateKey(day)
      const items = visible.filter(e => onDay(e, day))
      counts.set(key, items)
      const outside = day.getMonth() !== month.getMonth()
      const cell = node('button', '', outside ? 'day outside' : 'day')
      cell.dataset.day = key
      const active = key === dateKey(selected)
      cell.setAttribute('aria-pressed', active)
      cell.tabIndex = active ? 0 : -1
      if (key === today) cell.setAttribute('aria-current', 'date')
      cell.setAttribute('aria-label', short(day) + ' 星期' + weeks[weekday(day)] + '，' + items.length + ' 项日程')
      const markers = node('span', '', 'markers')
      for (const entry of items.slice(0, items.length > 2 ? 1 : 2)) {
        markers.append(node('span', entry.title || '无标题', 'marker ' + entry.calendarId))
      }
      if (items.length > 2) markers.append(node('span', '+' + (items.length - 1), 'more'))
      cell.append(node('span', day.getDate(), 'number'), markers)
      cell.onclick = () => choose(day, true)
      $('grid').append(cell)
    }
    const entries = counts.get(dateKey(selected)) || []
    $('selected-date').textContent = short(selected)
    $('selected-weekday').textContent = '星期' + weeks[weekday(selected)] + (dateKey(selected) === today ? ' · 今天' : '')
    $('count').textContent = entries.length + ' 项'
    $('agenda').replaceChildren()
    if (!entries.length) {
      const empty = node('p','','empty')
      const icon = document.createElementNS('http://www.w3.org/2000/svg','svg')
      icon.setAttribute('class','icon')
      icon.setAttribute('aria-hidden','true')
      const use = document.createElementNS(icon.namespaceURI,'use')
      use.setAttribute('href','#empty-day')
      icon.append(use)
      empty.append(icon,excluded.size ? '所选日历当天没有安排' : '这一天还没有安排')
      $('agenda').append(empty)
    }
    for (const entry of entries) {
      const item = node('button', '', 'appointment ' + entry.calendarId)
      const tags = [entry.location, entry.recurring && '重复日程', entry.calendarId === 'google' && 'Google · 只读']
      item.append(node('span', when(entry), 'time'), node('strong', entry.title || '无标题'))
      if (tags.some(Boolean)) item.append(node('span', tags.filter(Boolean).join(' · ')))
      item.onclick = () => edit(entry, selected)
      $('agenda').append(item)
    }
  }

  async function choose(day, focus = false) {
    if (+monthStart(day) !== +month) {
      await load(day)
    } else {
      selected = day
      render()
    }
    if (focus) $('grid').querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  }

  function step(n) {
    const day = monthStart(month, n)
    day.setDate(Math.min(selected.getDate(), offset(monthStart(day, 1), -1).getDate()))
    return day
  }

  $('prev').onclick = () => choose(step(-1))
  $('next').onclick = () => choose(step(1))
  $('today').onclick = () => choose(offset(new Date(), 0))
  $('new').onclick = () => edit(null, selected)
  $('grid').onkeydown = e => {
    const arrows = {ArrowRight:1, ArrowLeft:-1, ArrowDown:7, ArrowUp:-7}
    if (Object.hasOwn(arrows, e.key)) {
      e.preventDefault()
      choose(offset(selected, arrows[e.key]), true)
    }
  }

  return {
    get selected() { return selected },
    update(data, day) {
      state = data
      selected = day
      month = monthStart(day)
      $('filters').replaceChildren()
      if (!data.google) excluded.delete('google')
      for (const calendar of data.calendars) {
        const label = node('label', '', 'check ' + calendar.id)
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.checked = !excluded.has(calendar.id)
        input.onchange = () => {
          if (input.checked) excluded.delete(calendar.id)
          else excluded.add(calendar.id)
          render()
        }
        label.append(input, calendar.name)
        $('filters').append(label)
      }
      render()
    },
    revealPersonal() { excluded.delete('personal') },
  }
}

const localTime = date => dateKey(date) + 'T' + clock(date) + (date.getSeconds() ? ':' + pad(date.getSeconds()) : '')

export function openEvent(event, day, calendar) {
  const form = $('event')
  const fields = form.elements
  const readonly = calendar.readonly || !!event?.recurring
  form.reset()
  form.querySelector('.error').textContent = ''
  $('edit-heading').textContent = readonly ? '日程详情' : event ? '编辑日程' : '新建日程'
  $('event-source').textContent = calendar.name + (calendar.readonly ? ' · 只读，请在 Google 日历中编辑' :
    event?.recurring ? ' · 请通过 CalDAV 客户端编辑重复日程' : ' · 使用本机时区')
  for (const name of ['title','location','description','start','end']) fields[name].readOnly = readonly
  for (const name of ['title','location','description']) fields[name].value = event?.[name] ?? ''
  fields.allDay.checked = !!event?.allDay
  fields.allDay.disabled = readonly
  $('delete').hidden = !event || calendar.readonly
  $('delete').textContent = event?.recurring ? '删除整组重复日程' : '删除日程'
  $('save-event').hidden = readonly
  $('save-event').disabled = readonly

  let defaultStart = offset(day, 0)
  const now = new Date()
  defaultStart.setHours(dateKey(day) === dateKey(now) ? Math.min(now.getHours() + 1, 23) : 9)
  let first = localTime(defaultStart)
  let last = localTime(new Date(+defaultStart + 3600000))
  if (event) {
    first = event.allDay ? event.start : localTime(new Date(event.start))
    last = event.allDay ? dateKey(offset(dayOf(event.end), -1)) : localTime(new Date(event.end))
  }
  function setRange() {
    const allDay = fields.allDay.checked
    for (const input of [fields.start,fields.end]) {
      input.type = allDay ? 'date' : 'datetime-local'
      input.step = 'any'
    }
    fields.start.value = first
    fields.end.value = last
  }
  setRange()
  fields.allDay.onchange = () => {
    first = fields.start.value.slice(0,10) || dateKey(day)
    last = fields.end.value.slice(0,10) || first
    if (fields.allDay.checked) {
      if (fields.end.value.endsWith('T00:00') && last > first) last = dateKey(offset(dayOf(last), -1))
    } else {
      first += 'T09:00'
      last += 'T10:00'
    }
    setRange()
  }
  $('editor').showModal()
  if (!readonly) fields.title.focus()
}

export function eventData(form, original) {
  const {title, location, description, allDay, start, end} = form.elements
  if (!title.value.trim()) throw new Error('请填写标题')
  // The form includes the last full day. CalDAV and the API use an exclusive end.
  const first = allDay.checked ? start.value : new Date(start.value).toISOString()
  const last = allDay.checked ? dateKey(offset(dayOf(end.value), 1)) : new Date(end.value).toISOString()
  if (last <= first) throw new Error('结束时间必须晚于开始时间')
  return {
    href:original?.href, etag:original?.etag,
    title:title.value.trim(), location:location.value, description:description.value,
    allDay:allDay.checked, start:first, end:last,
  }
}
