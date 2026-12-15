import {normalizeUsername} from './username.js'

export function validateNewPassword(password) {
  const length = [...password].length
  if (length < 8 || length > 32) throw new Error('密码需为 8～32 个字符')
}

// The server also authenticates this verifier with a separate Worker secret.
// Keep the expensive password derivation off the Worker CPU budget.
export async function derivePassword(username, password) {
  if (!globalThis.crypto?.subtle) throw new Error('请使用 HTTPS 或 localhost 访问栖历')
  const response = await fetch('/api/salt', {cache:'no-store'})
  if (!response.ok) throw new Error('无法获取登录参数，请检查服务配置')
  const { salt } = await response.json()
  return stretch(username, password, salt)
}

export async function stretch(username, password, salt) {
  const bytes = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600000,
    salt: bytes.encode('qili:v1:' + salt + ':' + normalizeUsername(username).toLowerCase()),
  }, key, 256)
  return Array.from(new Uint8Array(bits), n => n.toString(16).padStart(2, '0')).join('')
}
