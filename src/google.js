import { assert, bytes, hex, limitedText, MiB } from './common.js'
import { mac } from './auth.js'
import { splitCalendar } from './ical.js'

function googleUrl(value) {
  assert(typeof value === 'string' && value.length <= 2048,400,'请粘贴 Google 日历的 iCal 地址')
  let url
  try { url = new URL(value) } catch {}
  assert(url?.origin === 'https://calendar.google.com' && !url.username && !url.password &&
      !url.hash && !url.search && /^\/calendar\/ical\/[^/]+\/(public|private-[\w-]+)\/basic\.ics$/.test(url.pathname),
    400,'仅支持 calendar.google.com 提供的公开或非公开 iCal 地址')
  return url.href
}

const unhex = text => Uint8Array.from(text.match(/../g), part => parseInt(part,16))
async function key(env) {
  return crypto.subtle.importKey('raw',unhex(await mac(env,'aes','google-v1')),'AES-GCM',false,['encrypt','decrypt'])
}
async function seal(env, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return hex(iv) + hex(await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(env),bytes(value)))
}
async function open(env, value) {
  const cipher = unhex(value)
  const data = await crypto.subtle.decrypt({name:'AES-GCM',iv:cipher.slice(0,12)},await key(env),cipher.slice(12))
  return new TextDecoder().decode(data)
}

const emptyWarning = '订阅返回空日历，已保留旧日程。下次仍为空才清空订阅副本。'
const failed = '无法获取有效的 Google 日历，已保留上次数据，请检查订阅地址或稍后重试。'
export async function sync(env, store, action, value) {
  const row = await env.DB.prepare('SELECT * FROM subscription WHERE id=1').first()
  if (action === 'disconnect') return store.replaceFeed(row.revision,null,[],null)
  const replacing = action === 'google'
  if (!replacing && !row.encrypted) {
    if (action === 'cron') return
    assert(false,404,'未设置订阅')
  }
  const source = replacing ? googleUrl(value) : googleUrl(await open(env,row.encrypted))
  const encrypted = replacing ? await seal(env,source) : row.encrypted
  try {
    const headers = {Accept:'text/calendar'}
    if (!replacing && row.httpETag && row.error !== emptyWarning) headers['If-None-Match'] = row.httpETag
    const response = await fetch(source,{headers,redirect:'error',signal:AbortSignal.timeout(20000)})
    if (response.status === 304 && headers['If-None-Match']) {
      return await store.replaceFeed(row.revision,encrypted,null,row.httpETag)
    }
    if (response.status !== 200) throw new Error()
    const entries = splitCalendar(await limitedText(response, 8*MiB),true)
    if (!entries.length && !replacing && row.error !== emptyWarning &&
        await env.DB.prepare("SELECT 1 FROM events WHERE calendar='google' AND uid IS NOT NULL LIMIT 1").first()) {
      await env.DB.prepare('UPDATE subscription SET error=? WHERE id=1 AND revision=?').bind(emptyWarning,row.revision).run()
      assert(false,409,emptyWarning)
    }
    await store.replaceFeed(row.revision,encrypted,entries,response.headers.get('etag'))
  } catch (error) {
    if (error.status === 409) throw error
    if (!replacing) {
      await env.DB.prepare('UPDATE subscription SET error=? WHERE id=1 AND revision=?').bind(failed,row.revision).run()
    }
    assert(false,502,failed)
  }
}
