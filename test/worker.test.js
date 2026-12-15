import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../src/index.js'
import { CalendarStore } from '../src/store.js'
import { random } from '../src/common.js'
import { memoryEnv } from './database.js'
import { stretch } from '../public/password.js'

const host = 'https://calendar.example'
const state = '/api/state?start=' + Date.parse('2026-03-01') + '&end=' + Date.parse('2026-04-01')
const event = {title:'早茶 ☕',allDay:false,start:'2026-03-31T01:00:00.000Z',end:'2026-03-31T02:00:00.000Z'}
const sample = ['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:one','DTSTART;VALUE=DATE:20260311',
  'SUMMARY:出行','END:VEVENT','END:VCALENDAR',''].join('\r\n')

test('HTML uses a fresh script nonce while refusing arbitrary inline code',async () => {
  const env = memoryEnv()
  env.ASSETS = {fetch: () => new Response('<html></html>',{headers:{'Content-Type':'text/html; charset=utf-8'}})}
  const {request} = client(env)
  const policy = async () => (await request('/')).headers.get('Content-Security-Policy')
  const first = await policy()
  assert.match(first,/script-src 'self' 'nonce-[0-9a-f]{32}';/)
  assert.notEqual(first,await policy())
  assert.doesNotMatch(first,/script-src[^;]*unsafe-inline/)
})

function client(env=memoryEnv()) {
  let cookie = ''
  const account = {username:'owner', password:random(),token:env.SETUP_TOKEN}
  function request(path,method='GET',headers={},body) {
    return worker.fetch(new Request(host + path,{method,body,headers:{cookie,...headers}}),env)
  }
  async function post(action,body={},status=200) {
    const response = await request('/api/'+action,'POST',{'Content-Type':'application/json',Origin:host},JSON.stringify(body))
    const payload = await response.json()
    assert.equal(response.status,status,action+': '+(payload.error ?? 'unexpected status'))
    if (response.headers.has('Set-Cookie')) {
      assert.match(response.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict; Secure/)
      cookie = response.headers.get('Set-Cookie').split(';')[0]
    }
    return payload
  }
  return {env,account,request,post,month: async () => (await request(state)).json()}
}

test('first owner only, same-origin and session epoch enforcement, independent app passwords',async () => {
  const {env,account,request,post,month} = client()
  assert.equal((await request('/api/session').then(r => r.json())).setup,true)
  assert.equal((await request(state)).status,401)
  assert.equal((await request('/api/setup','POST',{Origin:'https://elsewhere.example'})).status,403)
  const {salt} = await request('/api/salt').then(r => r.json())
  account.password = await stretch(account.username,random(),salt)
  await post('setup',{...account,token:random()},403)
  await post('setup',account)
  await post('setup',account,409)
  const other = client(env)
  await other.post('login',account)
  const {password} = await post('devices',{name:'我的手机'})
  const auth = secret => ({Authorization:'Basic '+btoa('owner:'+secret),Depth:'0'})
  assert.equal((await request('/.well-known/caldav','PROPFIND')).status,307)
  assert.equal((await request('/','PROPFIND',auth(account.password))).status,401)
  assert.equal((await request('/','PROPFIND',auth(password))).status,207)
  const newKey = random()
  await post('password',{oldPassword:account.password,password:newKey})
  assert.equal((await other.request(state)).status,401)
  assert.equal((await request('/dav/','PROPFIND',auth(password))).status,207)
  const {devices} = await month()
  assert.equal(devices.length,1)
  assert.equal(devices[0].name,'我的手机')
  assert.equal(JSON.stringify(devices).includes(password),false)
  await post('revoke',{id:devices[0].id})
  assert.equal((await request('/dav/','PROPFIND',auth(password))).status,401)
  await post('logout')
  await post('login',account,401)
  await post('login',{...account,password:newKey})
  assert.equal((await month()).username,'owner')
})

test('owner names allow 1–40 Unicode code points while rejecting ambiguous DAV paths and Basic credentials',async () => {
  const {account,post} = client()
  for (const username of ['', '   ', '.', '..', '日:程', '日/程', '日\\程', '日\u0000程', '日\t程',
    '日\u007f程', '日'.repeat(41), '𠮷'.repeat(41)]) {
    await post('setup',{...account,username},400)
  }
  for (const username of ['栖', '𠮷'.repeat(40)]) {
    const owner = client()
    await owner.post('setup',{...owner.account,username})
    assert.equal((await owner.month()).username,username)
  }
})

test('normalized Chinese names with spaces work for web login, password changes and UTF-8 DAV discovery',async () => {
  const {account,post,request,month} = client()
  const username = '小栖 Café'
  const alternate = username.normalize('NFD')
  const {salt} = await request('/api/salt').then(r => r.json())
  const shortPassword = random(4) // Eight characters, only the derived key goes over the wire.
  const password = await stretch(alternate,shortPassword,salt)
  await post('setup',{token:account.token,username:alternate,password})
  assert.equal((await month()).username,username)
  const device = await post('devices',{name:'手机'})
  await post('logout')
  await post('login',{username,password:await stretch(username,shortPassword,salt)})
  const next = await stretch(username,random(16),salt)
  await post('password',{oldPassword:password,password:next})
  await post('logout')
  await post('login',{username,password},401)
  await post('login',{username:alternate,password:next})
  assert.equal((await month()).username,username)

  const find = (path,name,depth='0') => request(path,'PROPFIND',{
    Authorization:'Basic '+Buffer.from(name+':'+device.password,'utf8').toString('base64'), Depth:depth,
  })
  const encoded = encodeURIComponent(username)
  const principal = '/dav/principals/'+encoded+'/'
  const home = '/dav/calendars/'+encoded+'/'
  const root = await find('/dav/',alternate)
  assert.equal(root.status,207)
  assert.ok((await root.text()).includes('<D:current-user-principal><D:href>'+principal+'</D:href>'))
  const owner = await find(principal,username)
  assert.equal(owner.status,207)
  assert.ok((await owner.text()).includes('<C:calendar-home-set><D:href>'+home+'</D:href>'))
  const calendars = await find(home,username,'1')
  assert.equal(calendars.status,207)
  assert.ok((await calendars.text()).includes('<D:href>'+home+'personal/</D:href>'))
  assert.equal((await find('/dav/calendars/'+encodeURIComponent(alternate)+'/personal/',username)).status,207)
  assert.equal((await find(home,'另一位用户')).status,401)
})

test('web editor, calendar views, UID-safe import, export, conditional changes & tombstones',async () => {
  const {env,account,post,request,month} = client()
  await post('setup',account)
  const store = new CalendarStore(env.DB)
  const saved = await post('event',event)
  assert.equal((await month()).events[0].title,event.title)
  const changed = await post('event',{...event,...saved,title:'修改'})
  await post('delete',saved,412)
  await post('event',{...event,...saved},412)
  assert.deepEqual(await post('import',{ics:sample}),{added:1,skipped:0})
  assert.deepEqual(await post('import',{ics:sample}),{added:0,skipped:1})
  await post('import',{ics:'invalid'},400)
  assert.equal((await month()).events.length,2)
  const dump = await request('/api/export?calendar=personal').then(r => r.text())
  assert.match(dump,/SUMMARY:修改/)
  assert.match(dump,/SUMMARY:出行/)
  await post('delete',changed)
  const rows = await store.changes('personal',0,4)
  assert.equal(rows.length,2)
  const tombstone = rows.find(r => r.deleted)
  assert.equal(tombstone.ics,null)
  assert.equal(tombstone.href,saved.href)
  assert.equal((await store.calendars())[0].version,4)
})

test('Google snapshot, encrypted URL, validated host, conditional refresh, failure/recovery and disconnect', async t => {
  const {env,account,post,month} = client()
  await post('setup',account)
  const store = new CalendarStore(env.DB)
  const url = 'https://calendar.google.com/calendar/ical/owner%40example.com/private-example/basic.ics'
  let body = sample
  const mock = t.mock.method(globalThis,'fetch',async () => body === null ?
    new Response(null,{status:304}) : new Response(body,{headers:{etag:'"abc"'}}))
  await post('google',{url:url.replace('google.com','google.com.invalid')},400)
  assert.equal(mock.mock.callCount(),0)
  await post('google',{url})
  assert.equal(mock.mock.calls[0].arguments[1].redirect,'manual')
  assert.equal((await month()).events[0].calendarId,'google')
  const row = await env.DB.prepare('SELECT * FROM subscription').first()
  assert.ok(row.encrypted && !row.encrypted.includes('private-example'))
  body = null
  await post('refresh')
  assert.equal(mock.mock.calls[1].arguments[1].headers['If-None-Match'],'"abc"')
  body = '<html>not a calendar</html>'
  await post('refresh',{},502)
  assert.ok((await month()).google.error)
  assert.equal((await month()).events.length,1)
  body = sample.replace('出行','会议')
  await worker.scheduled({},env)
  assert.equal((await month()).events[0].title,'会议')
  assert.equal((await month()).google.error,null)
  body = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'
  await post('refresh',{},409)
  assert.equal((await month()).events.length,1)
  await post('refresh')
  assert.equal((await month()).events.length,0)
  await post('disconnect')
  assert.equal((await month()).google,null)
  await assert.rejects(store.replaceFeed(row.revision,row.encrypted,[],null),{status:409})
  assert.equal((await store.calendars()).length,1)
})

test('Google failures distinguish a web link, a private calendar and download or parsing errors without exposing URLs', async t => {
  const {account,post,month} = client()
  await post('setup',account)
  const base = 'https://calendar.google.com/calendar/'
  const url = base+'ical/owner%40example.com/private-example/basic.ics'
  const mock = t.mock.method(globalThis,'fetch',async () => {throw new Error('Failed: '+url)})
  assert.match((await post('google',{url:base+'embed?src=owner'},400)).error,/展示网页/)
  assert.equal(mock.mock.callCount(),0)
  const {error} = await post('google',{url},502)
  assert.match(error,/连接 Google 日历失败.*未保存订阅/)
  assert.doesNotMatch(error,/private-example|owner|已保留/)
  for (const [status,pattern] of [[302,/跳转/],[403,/公开日历/],[404,/非公开网址/],[429,/频率/],[503,/503/]]) {
    mock.mock.mockImplementation(async () => new Response(null,{status,headers:{Location:url}}))
    const result = await post('google',{url:url.replace('private-example','public')},502)
    assert.match(result.error,pattern)
    assert.ok(result.error.includes('HTTP '+status))
    assert.doesNotMatch(result.error,/private-example|owner|已保留/)
  }
  mock.mock.mockImplementation(async () => new Response(null,{headers:{'Content-Length':String(9*1024*1024)}}))
  assert.match((await post('google',{url},502)).error,/8 MiB/)
  mock.mock.mockImplementation(async () => new Response('<html>'+url+'</html>'))
  assert.match((await post('google',{url},502)).error,/日历文件/)
  mock.mock.mockImplementation(async () => new Response(sample.replace('UID:one','UID:')))
  assert.match((await post('google',{url},502)).error,/无法解析/)
  assert.equal((await month()).google,null)
})

test('Google feed replacement and failed refresh preserve the existing subscription and events',async t => {
  const {env,account,post,month} = client()
  await post('setup',account)
  const url = 'https://calendar.google.com/calendar/ical/owner%40example.com/private-example/basic.ics'
  const mock = t.mock.method(globalThis,'fetch',async () => new Response(sample))
  await post('google',{url})
  const row = () => env.DB.prepare('SELECT * FROM subscription').first()
  const original = await row()
  mock.mock.mockImplementation(async () => new Response(null,{status:302,headers:{Location:url}}))
  const failed = await post('google',{url:url.replace('private-example','public')},502)
  assert.match(failed.error,/302.*保留原订阅/)
  assert.deepEqual(await row(),original)
  mock.mock.mockImplementation(async () => {throw new Error(url)})
  const refresh = await post('refresh',{},502)
  assert.match(refresh.error,/连接 Google 日历失败.*保留原订阅/)
  assert.doesNotMatch(refresh.error,/private-example|owner/)
  assert.equal((await row()).error,refresh.error)
  assert.equal((await row()).encrypted,original.encrypted)
  assert.equal((await month()).events[0].title,'出行')
})

test('failed passwords are rate limited',async () => {
  const {post,account} = client()
  await post('setup',account)
  for (let n=0;n<10;n++) await post('login',{...account,password:random()},401)
  await post('login',account,429)
})
