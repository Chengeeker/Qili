// Keep the original bytes of each VEVENT (including folded lines and alarms).
// Only split a structure we can identify unambiguously. The Worker remains
// responsible for validating the actual calendar and all event properties.
const limit = 80
const allowed = {
  VCALENDAR: ['VEVENT', 'VTIMEZONE'],
  VEVENT: ['VALARM'],
  VTIMEZONE: ['STANDARD', 'DAYLIGHT'],
}

export function batches(ics) {
  const original = [ics]
  if ((ics.match(/^BEGIN:VEVENT\r?$/gim) || []).length <= limit) return original
  const newline = ics.includes('\r\n') ? '\r\n' : '\n'
  if (/\r(?!\n)/.test(ics) || (newline === '\r\n' && /[^\r]\n/.test(ics))) return original

  // Split at logical content lines, keeping their original continuations.
  const lines = ics.split(/\r?\n(?![ \t])/)
  const trailing = lines.at(-1) === '' ? newline : ''
  if (trailing) lines.pop()
  if (!/^\uFEFF?BEGIN:VCALENDAR$/i.test(lines[0]) || !/^END:VCALENDAR$/i.test(lines.at(-1))) return original
  const common = [lines[0]]
  const stack = ['VCALENDAR']
  const groups = new Map()
  let begin, uid
  for (let i = 1; i < lines.length - 1; i++) {
    const raw = lines[i]
    const line = raw.replace(/\r?\n[ \t]/g, '')
    const parent = stack.at(-1)
    const tag = /^(BEGIN|END):([\w-]+)$/i.exec(line)
    if (tag) {
      const name = tag[2].toUpperCase()
      if (tag[1].toUpperCase() === 'BEGIN') {
        if (!allowed[parent]?.includes(name)) return original
        stack.push(name)
        if (name === 'VEVENT') begin = i
      } else {
        if (stack.length < 2 || stack.pop() !== name) return original
        if (name === 'VEVENT') {
          if (!uid) return original
          if (!groups.has(uid)) groups.set(uid, [])
          groups.get(uid).push(lines.slice(begin, i + 1).join(newline))
          begin = uid = undefined
          continue
        }
      }
    } else {
      if (!/^[\w-]+(?:;[^:]+)?:/.test(line) || /^(BEGIN|END)[;:]/i.test(line)) return original
      if (parent === 'VEVENT' && /^UID[;:]/i.test(line)) {
        // Ambiguous parameter syntax or escaped UID values go to the full parser.
        const value = /^UID(?:;VALUE=TEXT)?:([^\\\r\n]+)$/i.exec(line)?.[1]
        if (uid || !value || value !== value.trim()) return original
        uid = value
      }
    }
    if (begin === undefined) common.push(raw)
  }
  if (stack.length !== 1 || groups.size <= limit) return original

  const prefix = common.join(newline) + newline
  // Never multiply a huge shared header into an unbounded number of copies.
  if (prefix.length * Math.ceil(groups.size / limit) > 16 * 1024 * 1024) return original
  const all = [...groups.values()]
  const result = []
  for (let i = 0; i < all.length; i += limit) {
    const body = all.slice(i, i + limit).flat().join(newline)
    result.push(prefix + body + newline + lines.at(-1) + trailing)
  }
  return result
}
