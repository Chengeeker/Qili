import { assert, bytes, hex, json, random } from './common.js'
import { normalizeUsername, usernameError } from '../public/username.js'

const cookieName = '__Host-qili'
const lifetime = 14 * 86400
const cookie = (token, age) => cookieName + '=' + token + '; Max-Age=' + age + '; Path=/; HttpOnly; SameSite=Strict; Secure'
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
function hmacKey(env) {
  assert(env.SECRET_KEY?.length >= 32,503,'请先配置 Worker 密钥')
  return crypto.subtle.importKey('raw', bytes(env.SECRET_KEY), {name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
}
export async function mac(env, context, value) {
  return hex(await crypto.subtle.sign('HMAC', await hmacKey(env), bytes(context + ':' + value)))
}
async function verify(env, context, value, expected) {
  const signature = Uint8Array.from(expected.match(/../g), b => parseInt(b,16))
  return crypto.subtle.verify('HMAC',await hmacKey(env),signature,bytes(context + ':' + value))
}
export async function session(request,env) {
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-qili=([a-f0-9]{64})(?:;|$)/)?.[1]
  if (!token) return null
  return env.DB.prepare(`SELECT o.username,s.digest,o.epoch FROM owner o JOIN sessions s ON s.epoch=o.epoch
    WHERE s.digest=? AND s.expires>?`).bind(await mac(env,'session',token), Date.now()).first()
}
async function issueSession(env, epoch) {
  const token = random()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires<=? OR epoch<?').bind(Date.now(),epoch),
    env.DB.prepare('INSERT INTO sessions VALUES(?,?,?)')
      .bind(await mac(env,'session',token),epoch,Date.now()+lifetime*1000),
  ])
  return json({},200,{'Set-Cookie':cookie(token,lifetime)})
}

// Failed login attempts share a short, IP-scoped budget. No raw IP is stored.
async function attemptKey(env,request,scope) {
  const key = await mac(env,scope,request.headers.get('CF-Connecting-IP') || 'local')
  const row = await env.DB.prepare('SELECT strikes,expires FROM attempts WHERE key=?').bind(key).first()
  assert(!row || row.expires <= Date.now() || row.strikes < 10,429,'尝试次数过多，请稍后重试')
  return key
}
async function strike(env, key) {
  const now = Date.now()
  await env.DB.prepare(`INSERT INTO attempts VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET strikes=CASE WHEN expires<=? THEN 1 ELSE strikes+1 END,
    expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END`)
    .bind(key,now+600000,now,now).run()
}

export async function deviceUser(request,env) {
  const auth = request.headers.get('Authorization')
  if (!auth || !/^Basic /i.test(auth) || auth.length > 512) return null
  let decoded
  try {
    const raw = Uint8Array.from(atob(auth.slice(6)), ch => ch.charCodeAt(0))
    decoded = new TextDecoder('utf-8', {fatal:true}).decode(raw)
  } catch { return null }
  const sep = decoded.indexOf(':')
  const username = normalizeUsername(decoded.slice(0,sep)), password = decoded.slice(sep+1)
  if (sep <= 0 || usernameError(username) || !/^[a-f0-9]{32}$/.test(password)) return null
  const match = await env.DB.prepare('SELECT username FROM owner JOIN devices ON devices.digest=? WHERE owner.username=?')
    .bind(await mac(env,'device',password), username).first()
  return match?.username
}

export async function credentials(env,request,action,data,user) {
  const db = env.DB
  const username = normalizeUsername(data.username)
  const {password} = data
  if (action === 'logout') {
    if (user) await db.prepare('DELETE FROM sessions WHERE digest=?').bind(user.digest).run()
    return json({},200,{'Set-Cookie':cookie('',0)})
  }
  if (action === 'devices') {
    assert(typeof data.name === 'string' && data.name.trim().length && data.name.length<=50,400,'请填写设备名称，最多 50 字')
    const secret = random(16)
    await db.prepare('INSERT INTO devices VALUES(?,?,?,?)')
      .bind(crypto.randomUUID(),data.name.trim(),await mac(env,'device',secret),Date.now()).run()
    return json({password:secret})
  }
  if (action === 'revoke') {
    assert(typeof data.id === 'string',400,'设备标识无效')
    await db.prepare('DELETE FROM devices WHERE id=?').bind(data.id).run()
    return json({})
  }

  const key = await attemptKey(env,request,'web')
  const row = await db.prepare('SELECT username,verifier,epoch FROM owner WHERE id=1').first()
  assert(validDigest(password),400,'请使用栖历登录页面输入密码')
  if (action === 'setup') {
    assert(!row,409,'已有个人账号，请直接登录')
    const invalid = usernameError(username)
    assert(!invalid,400,invalid)
    assert(env.SETUP_TOKEN?.length >= 24,503,'服务尚未配置初始化密钥')
    const ok = typeof data.token === 'string' && await verify(env,'setup',data.token.trim(),await mac(env,'setup',env.SETUP_TOKEN))
    if (!ok) {
      await strike(env,key)
      assert(false,403,'初始化密钥不正确')
    }
    const owner = await db.prepare('INSERT OR IGNORE INTO owner(id,username,verifier) VALUES(1,?,?) RETURNING epoch')
      .bind(username,await mac(env,'web',password)).first()
    assert(owner,409,'已有个人账号，请直接登录')
    return issueSession(env,owner.epoch)
  }
  const current = action === 'password' ? data.oldPassword : password
  if (!row || row.username !== (user?.username ?? username) || !validDigest(current) ||
      !await verify(env,'web',current,row.verifier)) {
    await strike(env,key)
    assert(false,401,'用户名或密码不正确')
  }
  if (action === 'password') {
    const changed = await db.prepare('UPDATE owner SET verifier=?,epoch=epoch+1 WHERE id=1 AND epoch=? RETURNING epoch')
      .bind(await mac(env,'web',password),row.epoch).first()
    assert(changed,409,'账号已更新，请重新登录')
    return issueSession(env,changed.epoch)
  }
  return issueSession(env,row.epoch)
}
