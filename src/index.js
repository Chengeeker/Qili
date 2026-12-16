import { credentials, davIdentity, mac, session } from './auth.js'
import { assert, bytes, json, limitedText, MiB, parseInput, random } from './common.js'
import { dav } from './dav.js'
import { sync } from './google.js'
import { makeEvent, mergeCalendar, occurrences, splitCalendar } from './ical.js'
import { CalendarStore } from './store.js'

const day = 86400000
const security = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
  'Cache-Control': 'private, no-store',
}
const davHeader = { DAV:'1, calendar-access' }

async function month(db,store,user,url) {
  const start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'))
  assert(url.searchParams.has('start') && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start < end && end-start <= 62*day && Math.abs(start) < 8e15 && Math.abs(end) < 8e15,400,'日期范围无效')
  const iso = n => new Date(n).toISOString().slice(0,10)
  // Use cached previews for one-off events and leave a day on either side
  // for browser timezones. Expand only series for the visible month.
  const [devices,google,rows] = await db.batch([
    db.prepare('SELECT id,name,created FROM devices ORDER BY created DESC'),
    db.prepare('SELECT lastSync,error FROM subscription WHERE encrypted IS NOT NULL'),
    db.prepare(`SELECT calendar AS calendarId,href,etag,preview,
      CASE WHEN preview IS NULL THEN ics END AS ics FROM events
      WHERE uid IS NOT NULL AND (preview IS NULL OR
        (json_extract(preview,'$.start') < ? AND json_extract(preview,'$.end') >= ?))`)
      .bind(iso(end+2*day),iso(start-day)),
  ])
  const events = []
  let warnings = 0
  for (const {calendarId,href,etag,preview,ics} of rows.results) {
    try {
      const items = preview ? [JSON.parse(preview)] : occurrences(ics,start-day,end+day)
      for (const item of items) {
        if (!item.allDay && (Date.parse(item.start) >= end ||
            (Date.parse(item.end) <= start && Date.parse(item.start) < start))) continue
        events.push({calendarId,href,etag,...item})
      }
    } catch { warnings++ }
  }
  return json({username:user.username,sharedLogin:user.sharedLogin,deviceSession:user.deviceSession,
    calendars:await store.calendars(),devices:devices.results,
    google:google.results[0] || null,events,warnings})
}

async function api(request,env,url,store) {
  const action = url.pathname.slice(5)
  const db = env.DB
  if (request.method === 'GET' && (action === 'salt' || action === 'session')) {
    const owner = await db.prepare('SELECT davVerifier IS NOT NULL AS enabled FROM owner WHERE id=1').first()
    const sharedLogin = !!owner?.enabled
    if (action === 'salt') return json({salt:await mac(env,'kdf','v1'),sharedLogin})
    const user = await session(request,env)
    return json({setup:!owner,username:user?.username ?? null,sharedLogin})
  }
  const user = await session(request,env)
  const publicAction = ['login','setup','logout'].includes(action)
  assert(user || publicAction,401,'请先登录')
  if (request.method === 'GET') {
    if (action === 'state') return month(db,store,user,url)
    if (action === 'export') {
      const id = url.searchParams.get('calendar')
      assert((await store.calendars()).some(c => c.id === id),404,'找不到日历')
      const data = mergeCalendar((await store.list(id)).map(e => e.ics))
      return new Response(data,{headers:{
        'Content-Type':'text/calendar; charset=utf-8',
        'Content-Disposition':'attachment; filename="qili-' + id + '.ics"',
      }})
    }
    assert(false,404,'找不到页面')
  }
  assert(request.method === 'POST',405,'请求方式无效')
  assert(request.headers.get('Origin') === url.origin,403,'仅支持同源请求')
  assert(request.headers.get('Content-Type')?.split(';')[0].trim() === 'application/json',415,'需要 JSON 请求')
  const raw = await limitedText(request,action === 'import' ? 18*MiB : 100*1024)
  const data = parseInput(() => JSON.parse(raw))
  assert(data && typeof data === 'object' && !Array.isArray(data),400,'请求格式错误')
  if (publicAction || ['password','devices','revoke','sharing'].includes(action)) {
    return credentials(env,request,action,data,publicAction ? (action === 'logout' ? user : null) : user)
  }
  if (['google','refresh','disconnect'].includes(action)) {
    await sync(env,store,action,data.url)
    return json({})
  }
  if (action === 'import') {
    assert(typeof data.ics === 'string' && bytes(data.ics).length <= 8*MiB,413,'每份 ICS 文件最多 8 MiB')
    return json(await store.import(parseInput(() => splitCalendar(data.ics,true))))
  }
  if (action === 'event' || action === 'delete') {
    const edit = data.href != null || action === 'delete'
    let old
    if (edit) {
      assert(typeof data.href === 'string' && typeof data.etag === 'string',400,'缺少日程版本')
      old = await store.get('personal',data.href)
      assert(old && data.etag === old.etag,412,'日程已变更，请刷新后重试')
    }
    if (action === 'delete') {
      await store.remove('personal',data.href,{ifMatch:data.etag})
      return json({})
    }
    assert(data.title?.length <= 200 && (data.location?.length ?? 0) <= 500 &&
      (data.description?.length ?? 0) <= 10000,400,'标题、地点或备注过长')
    const {ics} = parseInput(() => makeEvent(data,old?.ics))
    const href = old?.href ?? crypto.randomUUID()+'.ics'
    const {etag} = await store.put('personal',href,ics,edit ? {ifMatch:old.etag} : {ifNoneMatch:'*'})
    return json({href,etag})
  }
  assert(false,404,'找不到操作')
}

async function route(request,env) {
  const url = new URL(request.url), path = url.pathname
  if (url.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) {
    return new Response(null,{status:403})
  }
  const store = new CalendarStore(env.DB)
  if (path.startsWith('/api/')) return api(request,env,url,store)
  if (/^\/\.well-known\/caldav\/?$/.test(path)) {
    return new Response(null,{status:307,headers:{...davHeader, Location:url.origin + '/dav/'}})
  }
  if (/^\/dav(\/|$)/.test(path) || (path === '/' && !['GET','HEAD'].includes(request.method))) {
    if (request.method === 'OPTIONS') return new Response(null,{status:200,headers:{
      ...davHeader,Allow:'OPTIONS, GET, HEAD, PROPFIND, REPORT, PUT, DELETE',
    }})
    const identity = await davIdentity(request,env)
    if (!identity) return new Response(null,{status:401,headers:{...davHeader,'WWW-Authenticate':'Basic realm="Qili", charset="UTF-8"'}})
    const result = await dav(request,identity.username,store)
    if (request.method === 'PROPFIND') result.headers.set('X-Qili-Auth',identity.kind)
    return result
  }
  return env.ASSETS.fetch(request)
}

export default {
  async fetch(request,env) {
    let result
    try {
      result = await route(request,env)
    } catch (error) {
      const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
      result = json({error: known ? error.message : '服务暂时无法处理请求，请稍后重试'},known ? error.status : 500)
    }
    const response = new Response(result.body,result)
    for (const [name,value] of Object.entries(security)) {
      if (name === 'Cache-Control' && response.headers.has('DAV')) continue
      response.headers.set(name,value)
    }
    // Cloudflare can attach the same per-response nonce to its own browser
    // checks. Keep arbitrary inline scripts blocked on the login page.
    if (response.headers.get('Content-Type')?.startsWith('text/html')) {
      const policy = security['Content-Security-Policy'].replace("script-src 'self'",
        "script-src 'self' 'nonce-" + random(16) + "'")
      response.headers.set('Content-Security-Policy',policy)
    }
    return response
  },
  async scheduled(_event,env) {
    await env.DB.prepare('DELETE FROM attempts WHERE expires<=?').bind(Date.now()).run()
    await env.DB.prepare('DELETE FROM sessions WHERE expires<=?').bind(Date.now()).run()
    await env.DB.prepare('DELETE FROM device_sessions WHERE expires<=?').bind(Date.now()).run()
    await sync(env,new CalendarStore(env.DB),'cron')
  },
}
