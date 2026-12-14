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
  const {password} = await post('devices',{name:'OPPO'})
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
  assert.equal(JSON.stringify(devices).includes(password),false)
  await post('revoke',{id:devices[0].id})
  assert.equal((await request('/dav/','PROPFIND',auth(password))).status,401)
  await post('logout')
  await post('login',account,401)
  await post('login',{...account,password:newKey})
  assert.equal((await month()).username,'owner')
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
  assert.equal(mock.mock.calls[0].arguments[1].redirect,'error')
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

test('failed passwords are rate limited',async () => {
  const {post,account} = client()
  await post('setup',account)
  for (let n=0;n<10;n++) await post('login',{...account,password:random()},401)
  await post('login',account,429)
})
