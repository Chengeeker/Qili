// Run against the actual GitHub Actions artifact in workerd and ephemeral D1.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const token = () => randomBytes(32).toString('hex')
const bindings = {SETUP_TOKEN:token(), SECRET_KEY:token()}
const mf = new Miniflare(convertV4MiniflareOptions({
  host:'127.0.0.1', port:0, cf:false, modules:true, scriptPath:'dist/index.js',
  compatibilityDate:'2026-05-01', d1Databases:['DB'], bindings,
}))
try {
  const base = (await mf.ready).origin
  const db = await mf.getD1Database('DB')
  const ddl = readFileSync('migrations/0001_initial.sql','utf8').replace(/^--.*$/gm,'')
  for (const statement of ddl.trim().split(/;\r?\n(?=\s*(?:CREATE|INSERT INTO))/)) {
    await db.prepare(statement.trim()).run()
  }
  const triggers = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND tbl_name='events'").first()
  assert.equal(triggers.n,2)
  let cookie = ''
  async function post(action,data) {
    const result = await fetch(base+'/api/'+action,{method:'POST',body:JSON.stringify(data),
      headers:{Origin:base,'Content-Type':'application/json',cookie}})
    assert.equal(result.status,200,action+' failed')
    if (result.headers.has('Set-Cookie')) cookie = result.headers.get('Set-Cookie').split(';')[0]
    return result.json()
  }
  const username = '栖历 Tester'
  await post('setup',{username,password:token(),token:bindings.SETUP_TOKEN})
  const device = await post('devices',{name:'Synthetic test'})
  const ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:bundle\r\nDTSTART;VALUE=DATE:20260101\r\nSUMMARY:示例\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
  assert.equal((await post('import',{ics})).added,1)
  assert.equal((await post('import',{ics})).skipped,1)
  const res = await fetch(base+'/api/state?start=1767139200000&end=1767398400000',{headers:{cookie}})
  assert.equal((await res.json()).events[0].title,'示例')
  const {stdout} = await promisify(execFile)(process.execPath,['test/live-dav.mjs'],
    {env:{...process.env,QILI_URL:base,QILI_USER:username,QILI_DEVICE:device.password}})
  console.log(stdout)
} finally {
  await mf.dispose()
}
