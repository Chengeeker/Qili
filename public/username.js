// The browser, Worker and CalDAV clients must agree on the account name.
export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().normalize('NFC') : ''
}

export function usernameError(name) {
  if (!name || [...name].length > 40) return '用户名需为 1～40 个字符'
  // A Basic username precedes a colon and occupies one DAV path segment.
  if (name === '.' || name === '..' || /[:/\\]/.test(name)) {
    return '用户名不能含英文冒号、正斜杠或反斜杠，也不能只用一个或两个点'
  }
  if (/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(name)) return '用户名含有无效字符'
  return ''
}
