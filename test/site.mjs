// Read-only checks for a deployed instance. Never send authentication headers.
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'

const url = new URL(process.env.QILI_URL)
assert(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/')
const checks = [
  ['GET', '/', 200, async res => (await res.text()).includes('栖历 · Qili')],
  ['GET', '/app.js', 200, async res => (await res.text()).replaceAll('\r\n','\n') === readFileSync('public/app.js','utf8').replaceAll('\r\n','\n')],
  ['GET', '/api/session', 200, async res => (await res.json()).username === null],
  ['GET', '/api/salt', 200, async res => /^[0-9a-f]{64}$/.test((await res.json()).salt)],
  ['GET', '/api/state', 401],
  ['PROPFIND', '/.well-known/caldav', 307, res => res.headers.get('location') === url.origin + '/dav/'],
  ['OPTIONS', '/', 200, res => res.headers.get('dav')?.includes('calendar-access')],
  ['PROPFIND', '/dav/', 401, res => res.headers.get('www-authenticate')?.startsWith('Basic ')],
  ['REPORT', '/dav/', 401],
]
for (const [method,path,status,check] of checks) {
  try {
    const res = await fetch(new URL(path,url),{method,redirect:'manual',signal:AbortSignal.timeout(12000)})
    const ok = res.status === status && (!check || await check(res))
    const challenged = res.headers.get('cf-mitigated') === 'challenge'
    console.log(method,path,res.status,ok ? 'ok' : challenged ? 'Cloudflare challenge' : 'failed')
    if (!ok) process.exitCode = 1
  } catch {
    console.error(method,path,'request failed')
    process.exitCode = 1
  }
}
