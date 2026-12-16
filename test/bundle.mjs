// Run against the actual GitHub Actions artifact in workerd and ephemeral D1.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { davProofFor, stretch } from '../public/password.js'
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const token = () => randomBytes(32).toString('hex')
const bindings = {SETUP_TOKEN:token(), SECRET_KEY:token()}
const config = JSON.parse(readFileSync('wrangler.jsonc','utf8'))
const feedURL = 'https://calendar.google.com/calendar/ical/owner%40example.com/private-test/basic.ics'
const feed = ['BEGIN:VCALENDAR','VERSION:2.0','METHOD:PUBLISH','BEGIN:VEVENT','UID:from-google',
  'DTSTART;VALUE=DATE:20260101','SUMMARY:订阅日程','END:VEVENT','END:VCALENDAR',''].join('\r\n')
const requests = []
let redirect = false
const mf = new Miniflare(convertV4MiniflareOptions({
  host:'127.0.0.1', port:0, cf:false, modules:true, scriptPath:'dist/index.js',
  compatibilityDate:config.compatibility_date, compatibilityFlags:config.compatibility_flags,
  d1Databases:['DB'], bindings,
  // Exercise workerd's fetch implementation without contacting any real calendar.
  outboundService: async request => {
    requests.push({url:request.url, tag:request.headers.get('If-None-Match')})
    if (request.url !== feedURL) return new Response(null,{status:403})
    if (redirect) return Response.redirect('https://example.invalid/',302)
    if (request.headers.get('If-None-Match') === '"v1"') return new Response(null,{status:304})
    return new Response(feed,{headers:{'Content-Type':'text/calendar',ETag:'"v1"'}})
  },
}))
try {
  const base = (await mf.ready).origin
  const db = await mf.getD1Database('DB')
  for (const file of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort()) {
    const ddl = readFileSync('migrations/'+file,'utf8').replace(/^--.*$/gm,'')
    for (const statement of ddl.trim().split(/;\r?\n(?=\s*(?:CREATE|ALTER TABLE|INSERT INTO))/)) {
      await db.prepare(statement.trim()).run()
    }
  }
  const triggers = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND tbl_name='events'").first()
  assert.equal(triggers.n,2)
  let cookie = ''
  async function post(action,data,status=200) {
    const result = await fetch(base+'/api/'+action,{method:'POST',body:JSON.stringify(data),
      headers:{Origin:base,'Content-Type':'application/json',cookie}})
    assert.equal(result.status,status,action+' failed (outbound requests: '+requests.length+')')
    if (result.headers.has('Set-Cookie')) cookie = result.headers.get('Set-Cookie').split(';')[0]
    return result.json()
  }
  const username = '栖历 Tester'
  const raw = '测试:' + token().slice(0,16)
  const {salt} = await fetch(base+'/api/salt').then(r=>r.json())
  const password = await stretch(username,raw,salt)
  await post('setup',{username,password,token:bindings.SETUP_TOKEN})
  const device = await post('devices',{name:'Synthetic test'})
  const basic = secret => fetch(base+'/dav/',{method:'PROPFIND',headers:{
    Authorization:'Basic '+Buffer.from(username+':'+secret).toString('base64'),Depth:'0',
  }})
  assert.equal((await basic(raw)).status,401)
  await post('sharing',{enabled:true,password,davProof:await davProofFor(username,raw,salt)})
  const proof = await basic(raw)
  assert.equal(proof.status,207)
  assert.equal(proof.headers.get('X-Qili-Auth'),'web')
  const ownerCookie = cookie
  await post('login',{username,password:await stretch(username,device.password,salt),device:device.password})
  const deviceCookie = cookie
  assert.ok((await fetch(base+'/api/session',{headers:{cookie:deviceCookie}}).then(r=>r.json())).username)
  cookie = ownerCookie
  await post('sharing',{enabled:false,password})
  assert.equal((await fetch(base+'/api/session',{headers:{cookie:deviceCookie}}).then(r=>r.json())).username,null)
  assert.equal((await basic(raw)).status,401)
  assert.equal((await basic(device.password)).headers.get('X-Qili-Auth'),'device')
  console.log('通过密码通用回归，已核对默认隔离、双向登录、关闭后设备会话失效与原授权保留。')
  const ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:bundle\r\nDTSTART;VALUE=DATE:20260101\r\nSUMMARY:示例\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
  assert.equal((await post('import',{ics})).added,1)
  assert.equal((await post('import',{ics})).skipped,1)
  const res = await fetch(base+'/api/state?start=1767139200000&end=1767398400000',{headers:{cookie}})
  assert.equal((await res.json()).events[0].title,'示例')
  await post('google',{url:feedURL})
  await post('refresh',{})
  redirect = true
  await post('refresh',{},502)
  assert.deepEqual(requests,[
    {url:feedURL,tag:null},{url:feedURL,tag:'"v1"'},{url:feedURL,tag:'"v1"'},
  ])
  const snapshot = await fetch(base+'/api/state?start=1767139200000&end=1767398400000',{headers:{cookie}})
  const {google,events} = await snapshot.json()
  assert.match(google.error,/302/)
  assert.equal(events.find(e => e.calendarId === 'google')?.title,'订阅日程')
  await post('disconnect',{})
  console.log('通过 Google 订阅回归，已验证模拟下载、条件刷新、拒绝重定向和保留旧日程。')
  const {stdout} = await promisify(execFile)(process.execPath,['test/live-dav.mjs'],
    {env:{...process.env,QILI_URL:base,QILI_USER:username,QILI_DEVICE:device.password}})
  console.log(stdout)
} finally {
  await mf.dispose()
}
