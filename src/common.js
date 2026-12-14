export function assert(ok, status, message) {
  if (!ok) throw Object.assign(new Error(message), {status})
}
export const bytes = value => new TextEncoder().encode(value)
export const random = (n=32) => hex(crypto.getRandomValues(new Uint8Array(n)))
export const hex = data => Array.from(new Uint8Array(data), x => x.toString(16).padStart(2, '0')).join('')
export const json = (value, status = 200, headers) => Response.json(value, {status, headers})
export const MiB = 1024 * 1024

export async function limitedText(source, limit, preserveBOM = false) {
  assert(Number(source.headers.get('content-length')) <= limit, 413, '文件或请求过大')
  const decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:preserveBOM})
  let value = ''
  for await (const part of source.body ?? []) {
    limit -= part.byteLength
    assert(limit >= 0, 413, '文件或请求过大')
    value += parseInput(() => decoder.decode(part, {stream:true}))
  }
  return value + parseInput(() => decoder.decode())
}

export function parseInput(fn) {
  try { return fn() }
  catch (err) {
    if (err.status) throw err
    assert(false, 400, '无法解析日程，请检查日期、重复规则及 iCalendar 文件格式')
  }
}
