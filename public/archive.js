// Parse ZIP central directory entries in memory. No file paths touch disk.
// Data descriptors are supported because sizes come from the directory.
const MiB = 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})
function checksum(data) {
  let crc = -1
  for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
  return ~crc >>> 0
}
function check(ok, message = 'ZIP 文件损坏或不完整，请重新导出') {
  if (!ok) throw new Error(message)
}
function decode(data) {
  try { return decoder.decode(data) }
  catch { throw new Error('日历编码无效，请选择 UTF-8 格式的 ICS 文件') }
}
async function inflate(data, size) {
  let stream
  try { stream = new DecompressionStream('deflate-raw') }
  catch { throw new Error('浏览器不支持解压，请更新浏览器或直接选择 ICS 文件') }
  const reader = new Blob([data]).stream().pipeThrough(stream).getReader()
  const result = new Uint8Array(size)
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      check(offset + value.length <= size)
      result.set(value, offset)
      offset += value.length
    }
  } catch {
    await reader.cancel().catch(() => {})
    throw new Error('ZIP 解压失败，请检查文件或直接选择 ICS')
  }
  check(offset === size)
  return result
}
export async function readFiles(file) {
  check(file.size <= 20 * MiB, '所选文件超过 20 MiB')
  if (/\.ics$/i.test(file.name)) {
    check(file.size <= 8 * MiB, '单个日历不能超过 8 MiB')
    return [{name:file.name, ics:decode(await file.arrayBuffer())}]
  }
  check(/\.zip$/i.test(file.name), '请选择 Google 日历 ZIP 或标准 ICS 文件')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(bytes.buffer)
  const u16 = offset => view.getUint16(offset, true)
  const u32 = offset => view.getUint32(offset, true)
  let end = bytes.length - 22
  while (end >= Math.max(0, bytes.length - 65557) &&
         (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  check(end >= Math.max(0, bytes.length - 65557))
  const count = u16(end + 10)
  check(!u32(end + 4) && u16(end + 8) === count && count <= 4096,
    '不支持分卷、ZIP64 或包含超过 4096 项的压缩包')
  let dir = u32(end + 16), total = 0
  check(dir + u32(end + 12) === end)
  const files = []
  for (let i = 0; i < count; i++) {
    check(dir + 46 <= end && u32(dir) === 0x02014b50)
    const nameLen = u16(dir + 28)
    const next = dir + 46 + nameLen + u16(dir + 30) + u16(dir + 32)
    check(next <= end)
    const path = new TextDecoder().decode(bytes.subarray(dir + 46, dir + 46 + nameLen))
    if (/\.ics$/i.test(path) && !/(^|\/)(__MACOSX\/|\._)/i.test(path)) {
      const name = path.split(/[\\/]/).at(-1)
      const offset = u32(dir + 42), size = u32(dir + 24), method = u16(dir + 10)
      check(offset + 30 <= u32(end + 16) && u32(offset) === 0x04034b50)
      check(!(u16(dir + 8) & 1) && !(u16(offset + 6) & 1) && [0,8].includes(method),
        '仅支持未加密的标准 ZIP 文件')
      check(method === u16(offset + 8))
      total += size
      check(size <= 8 * MiB && total <= 32 * MiB && files.length < 128,
        '单个日历限 8 MiB，解压合计限 32 MiB，最多 128 个日历')
      const start = offset + 30 + u16(offset + 26) + u16(offset + 28)
      const stop = start + u32(dir + 20)
      check(stop <= u32(end + 16))
      const chunk = bytes.subarray(start, stop)
      const raw = method === 8 ? await inflate(chunk, size) : chunk
      check(raw.length === size && checksum(raw) === u32(dir + 16), 'ZIP 日历校验失败，请重新导出')
      files.push({name, ics:decode(raw)})
    }
    dir = next
  }
  check(dir === end)
  check(files.length, '压缩包中没有找到 .ics 日历文件')
  return files
}
