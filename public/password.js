import {normalizeUsername} from './username.js'

export function validateNewPassword(password) {
  const length = [...password].length
  if (length < 8 || length > 32) throw new Error('密码需为 8～32 个字符')
}

// The server also authenticates this verifier with a separate Worker secret.
// Keep the expensive password derivation off the Worker CPU budget.
async function parameters() {
  if (!globalThis.crypto?.subtle) throw new Error('请使用 HTTPS 或 localhost 访问栖历')
  const response = await fetch('/api/salt', {cache:'no-store'})
  if (!response.ok) throw new Error('无法获取登录参数，请检查服务配置')
  return response.json()
}

export async function derivePassword(username, password, onSharing) {
  const { salt, sharedLogin } = await parameters()
  onSharing?.(sharedLogin === true)
  return stretch(username, password, salt)
}

export async function deriveDavProof(username, password) {
  return davProofFor(username, password, (await parameters()).salt)
}

// CalDAV clients provide HTTP Basic credentials at every request. A separate,
// opt-in verifier avoids reusing the web proof as a DAV password. Both verifiers
// are protected with independent server-side HMACs before being stored.
export function davProofFor(username, password, salt) {
  return derive(username, password, salt, 'qili:dav:v1:', 10000)
}

export function stretch(username, password, salt) {
  return derive(username, password, salt, 'qili:v1:', 600000)
}

async function derive(username, password, salt, domain, iterations) {
  const bytes = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations,
    salt: bytes.encode(domain + salt + ':' + normalizeUsername(username).toLowerCase()),
  }, key, 256)
  return Array.from(new Uint8Array(bits), n => n.toString(16).padStart(2, '0')).join('')
}
