import { assert, bytes, hex, limitedText, MiB } from './common.js'
import { mac } from './auth.js'
import { splitCalendar } from './ical.js'

function googleUrl(value) {
  assert(typeof value === 'string' && value.length <= 2048,400,'请粘贴 Google 日历的 iCal 地址')
  let url
  try { url = new URL(value) } catch {}
  assert(!(url?.origin === 'https://calendar.google.com' && url.pathname === '/calendar/embed'),
    400,'这是日历展示网页。请在「集成日历」中复制「以 iCal 格式显示的非公开网址」。')
  assert(url?.origin === 'https://calendar.google.com' && !url.username && !url.password &&
      !url.hash && !url.search && /^\/calendar\/ical\/[^/]+\/(public|private-[\w-]+)\/basic\.ics$/.test(url.pathname),
    400,'请从 Google 日历的「集成日历」复制以 /basic.ics 结尾的完整 iCal 网址。')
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
class FeedError extends Error {}

function httpError(status, source) {
  const code = '（HTTP ' + status + '）'
  if (status >= 300 && status < 400) return 'Google 返回了跳转' + code + '。为保护订阅地址，栖历已停止访问。请重新复制 iCal 网址。'
  if ([401,403,404,410].includes(status)) {
    return (source.includes('/public/') ? '无法读取公开日历' : '无法访问该日历') + code +
      '。请在「集成日历」重新复制「以 iCal 格式显示的非公开网址」，无需公开日历。'
  }
  if (status === 429) return 'Google 暂时限制了请求频率' + code + '，请稍后重试。'
  return 'Google 未返回日历' + code + '，请稍后重试。'
}

async function download(source, etag) {
  const headers = {Accept:'text/calendar'}
  if (etag) headers['If-None-Match'] = etag
  let signal, response, text
  try {
    signal = AbortSignal.timeout(20000)
    // This workerd compatibility date rejects redirect: 'error' before sending.
    // Inspect the first response only. Never follow a Location with a private URL.
    response = await fetch(source,{headers,redirect:'manual',signal})
    if (response.status === 304 && etag) return {entries:null, etag}
    if (response.status !== 200) throw new FeedError(httpError(response.status,source))
    text = await limitedText(response, 8*MiB)
  } catch (error) {
    if (error instanceof FeedError) throw error
    if (error.status === 413) throw new FeedError('Google 日历超过 8 MiB，请改用分批导入。')
    if (error.status === 400) throw new FeedError('Google 返回的日历编码无效，请检查 iCal 网址。')
    throw new FeedError(signal?.aborted ? '下载 Google 日历超时，请稍后重试。' : '连接 Google 日历失败，请稍后重试。')
  }
  if (!/^BEGIN:VCALENDAR\b/i.test(text.trimStart())) {
    throw new FeedError('Google 返回的内容不是日历文件。请重新复制以 /basic.ics 结尾的 iCal 网址。')
  }
  try {
    return {entries:splitCalendar(text,true), etag:response.headers.get('etag')}
  } catch {
    throw new FeedError('已下载 Google 日历，但无法解析其中的日程。请检查日历格式、重复规则和日期。')
  }
}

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
    const tag = !replacing && row.error !== emptyWarning ? row.httpETag : null
    const {entries,etag} = await download(source,tag)
    if (entries?.length === 0 && !replacing && row.error !== emptyWarning &&
        await env.DB.prepare("SELECT 1 FROM events WHERE calendar='google' AND uid IS NOT NULL LIMIT 1").first()) {
      await env.DB.prepare('UPDATE subscription SET error=? WHERE id=1 AND revision=?').bind(emptyWarning,row.revision).run()
      assert(false,409,emptyWarning)
    }
    await store.replaceFeed(row.revision,encrypted,entries,etag)
  } catch (error) {
    if (error.status === 409) throw error
    // Only show messages we authored. Network errors can include the secret URL.
    const reason = error instanceof FeedError ? error.message : error.status === 413
      ? '单条日程及其重复例外超过 512 KiB，无法保存。' : '栖历保存订阅失败，请稍后重试。'
    const failed = reason + (row.encrypted ? '已保留原订阅和日程。' : '本次未保存订阅。')
    if (!replacing) {
      await env.DB.prepare('UPDATE subscription SET error=? WHERE id=1 AND revision=?').bind(failed,row.revision).run()
    }
    assert(false,error instanceof FeedError ? 502 : error.status === 413 ? 413 : 500,failed)
  }
}
