import test from 'node:test'
import assert from 'node:assert/strict'
import { davProofFor, stretch } from '../public/password.js'
import { random } from '../src/common.js'
import worker from '../src/index.js'
import { memoryEnv } from './database.js'

const origin = 'https://calendar.example'
const username = '青禾 Café'
const month = '/api/state?start=' + Date.UTC(2026,2,1) + '&end=' + Date.UTC(2026,3,1)
const collection = '/dav/calendars/' + encodeURIComponent(username) + '/personal/'

// Every browser gets an independent cookie jar. DAV calls never inherit browser cookies.
async function fixture(raw = '日程:🌅 ' + random(5)) {
  const env = memoryEnv()
  const send = (path,init) => worker.fetch(new Request(origin + path,init),env)
  const parameters = async () => (await send('/api/salt')).json()
  const {salt} = await parameters()
  const proofs = new Map()
  function proof(value) {
    if (!proofs.has(value)) proofs.set(value,stretch(username,value,salt))
    return proofs.get(value)
  }
  const davProof = value => davProofFor(username,value,salt)
  function browser(initialCookie='') {
    let cookie = initialCookie
    async function api(path,payload,expected=200) {
      const headers = {cookie,Origin:origin,'Content-Type':'application/json'}
      const res = await send(path, {headers,method:payload ? 'POST' : 'GET',body:JSON.stringify(payload)})
      assert.equal(res.status,expected,path)
      if (res.headers.has('Set-Cookie')) {
        assert.match(res.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict; Secure/)
        cookie = res.headers.get('Set-Cookie').split(';')[0]
      }
      return res.json()
    }
    const post = (action,data,status) => api('/api/'+action,data,status)
    const login = async (value,status=200,name=username) => post('login',{
      username:name,password:await proof(value),device:/^[a-f0-9]{32}$/.test(value) ? value : undefined,
    },status)
    const share = async (enabled,value=raw,status=200) => post('sharing',{
      enabled,password:await proof(value),davProof:enabled ? await davProof(value) : undefined,
    },status)
    return {post,login,share,state:status => api(month,undefined,status),session:() => api('/api/session'),
      snapshot:() => browser(cookie)}
  }
  function dav(value,method='PROPFIND',key='',headers={},body,name=username) {
    const Authorization = 'Basic ' + Buffer.from(name+':'+value,'utf8').toString('base64')
    return send(collection + key, {method,headers:{Authorization,Depth:'0',...headers},body})
  }
  async function discovery(value,kind,name) {
    const res = await dav(value,'PROPFIND','',{},undefined,name)
    assert.equal(res.status,kind ? 207 : 401)
    assert.equal(res.headers.get('X-Qili-Auth'),kind ?? null)
  }
  const owner = browser()
  await owner.post('setup',{username,password:await proof(raw),token:env.SETUP_TOKEN})
  const device = async name => (await owner.post('devices',{name})).password
  return {owner,browser,raw,device,proof,davProof,dav,discovery,parameters,db:env.DB}
}

test('password sharing is opt-in, requires the current web password and never accepts a proof as Basic auth',async () => {
  const {owner,browser,raw,device,proof,davProof,discovery,parameters,db} = await fixture()
  const key = await device('旧手机')
  assert.equal((await browser().session()).sharedLogin,false)
  assert.equal((await parameters()).sharedLogin,false)
  assert.equal((await owner.state()).deviceSession,false)
  await discovery(raw,null)
  await discovery(key,'device')
  await browser().login(key,401)
  await browser().share(true,raw,401)
  await owner.share(true,key,401)
  await owner.post('sharing',{enabled:true,password:await proof(raw)},400)
  assert.equal((await owner.state()).sharedLogin,false)
  await owner.share(true)
  assert.equal((await browser().session()).sharedLogin,true)
  assert.equal((await parameters()).sharedLogin,true)
  await discovery(raw,'web',username.normalize('NFD'))
  await discovery(raw,null,'另一用户')
  await discovery(key,'device')
  await discovery(await proof(raw),null)
  await discovery(await davProof(raw),null)
  const publicData = JSON.stringify([await owner.state(),await browser().session(),await parameters()])
  const stored = await db.prepare('SELECT verifier,davVerifier FROM owner').first()
  assert.ok(stored.davVerifier && stored.verifier !== stored.davVerifier)
  for (const secret of [raw,key,await proof(raw),await davProof(raw)]) {
    assert.ok(!publicData.includes(secret))
    assert.ok(!JSON.stringify(stored).includes(secret))
  }
  await owner.share(false,key,401)
  assert.equal((await owner.state()).sharedLogin,true)
})

test('device web sessions honor explicit logout and expiry without revoking calendar access',async () => {
  const {owner,browser,device,discovery,db} = await fixture()
  const key = await device('平板')
  await owner.share(true)
  const phone = browser()
  await phone.login(key)
  const prior = phone.snapshot()
  await phone.post('logout',{})
  await prior.state(401)
  await phone.login(key)
  await db.prepare('UPDATE device_sessions SET expires=0').run()
  await phone.state(401)
  await discovery(key,'device')
  assert.equal((await owner.state()).deviceSession,false)
})

test('existing and new devices can sign in and edit the same calendar as the web password',async () => {
  const {owner,browser,raw,device,dav} = await fixture()
  const old = await device('旧手机')
  await owner.share(true)
  const next = await device('新手机')
  const one = browser(), two = browser()
  await one.login(old,401,'另一用户')
  await one.login(old)
  await two.login(next)
  assert.equal((await one.state()).deviceSession,true)
  assert.equal((await two.state()).deviceSession,true)
  const ics = ['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:meeting','DTSTART:20260308T090000Z',
    'DTEND:20260308T100000Z','SUMMARY:会议','END:VEVENT','END:VCALENDAR',''].join('\r\n')
  const put = await dav(raw,'PUT','meeting.ics',{'If-None-Match':'*','Content-Type':'text/calendar'},ics)
  assert.equal(put.status,201)
  const [event] = (await one.state()).events
  assert.equal(event.title,'会议')
  await one.post('event',{...event,title:'改期'})
  for (const value of [raw,old,next]) {
    const fetched = await dav(value,'GET','meeting.ics')
    assert.equal(fetched.status,200)
    assert.match(await fetched.text(),/SUMMARY:改期/)
  }
  const {devices} = await owner.state()
  const id = devices.find(item => item.name === '旧手机').id
  await one.post('devices',{name:'未授权'},403)
  await two.post('revoke',{id},403)
  await owner.post('revoke',{id})
  await one.state(401)
  await browser().login(old,401)
  assert.equal((await dav(old)).status,401)
  assert.equal((await two.state()).events[0].title,'改期')
  assert.equal((await owner.state()).devices.length,1)
})

test('turning sharing off terminates device web sessions permanently without revoking DAV device access',async () => {
  const {owner,browser,device,discovery,raw} = await fixture()
  await owner.share(true)
  const key = await device('随身日历')
  const one = browser(), two = browser(), otherOwner = browser()
  await one.login(key)
  await two.login(key)
  await otherOwner.login(raw)
  await one.share(false,key,401)
  await one.share(false,raw)
  assert.equal((await one.state()).deviceSession,false)
  assert.equal((await otherOwner.state()).sharedLogin,false)
  await two.state(401)
  await discovery(key,'device')
  await discovery(raw,null)
  await browser().login(key,401)
  await owner.share(true)
  await two.state(401)
  await two.login(key)
  assert.equal((await two.state()).deviceSession,true)
})

test('changing a web password that resembles a device password rotates DAV access and invalidates prior sessions',async () => {
  const {owner,browser,device,discovery,raw,proof,davProof} = await fixture(random(16))
  await owner.share(true)
  const key = await device('手机')
  const web = browser(), phone = browser(), other = browser()
  await web.login(raw)
  assert.equal((await web.state()).deviceSession,false)
  await discovery(raw,'web')
  await phone.login(key)
  await other.login(key)
  const next = '新密码🌅' + random(5)
  const change = {password:await proof(next),davProof:await davProof(next)}
  // A browser tab opened before sharing was enabled must refresh before rotating the password.
  await web.post('password',{oldPassword:await proof(raw),password:change.password},409)
  await discovery(raw,'web')
  await discovery(next,null)
  await phone.post('password',{...change,oldPassword:await proof(key)},401)
  await phone.post('password',{...change,oldPassword:await proof(raw)})
  assert.equal((await phone.state()).deviceSession,false)
  assert.equal((await phone.state()).sharedLogin,true)
  await web.state(401)
  await other.state(401)
  await owner.state(401)
  await discovery(raw,null)
  await discovery(next,'web')
  await discovery(key,'device')
  await web.login(raw,401)
  await web.login(next)
  await other.login(key)
})

test('changing a password during Worker rollback retires the previous DAV verifier',async () => {
  const {owner,raw,device,discovery,parameters,db} = await fixture()
  const key = await device('手机')
  await owner.share(true)
  await discovery(raw,'web')
  await db.prepare('UPDATE owner SET verifier=?,epoch=epoch+1 WHERE id=1').bind(random()).run()
  assert.equal((await parameters()).sharedLogin,false)
  await discovery(raw,null)
  await discovery(key,'device')
})

test('failed device web logins share the web login rate limit',async () => {
  const {owner,browser,raw} = await fixture()
  await owner.share(true)
  const anonymous = browser()
  for (let i=0;i<10;i++) {
    await anonymous.post('login',{username,password:random(),device:random(16)},401)
  }
  await anonymous.login(raw,429)
})

test('DAV web password throttling is separate from the browser and leaves registered devices usable',async () => {
  const {owner,browser,raw,device,dav,discovery} = await fixture()
  const key = await device('已授权设备')
  for (let i=0;i<10;i++) await discovery(random(8),null)
  await owner.share(true)
  for (let i=0;i<10;i++) await discovery(random(8),null)
  assert.equal((await dav(raw)).status,429)
  await discovery(key,'device')
  await browser().login(raw)
})
