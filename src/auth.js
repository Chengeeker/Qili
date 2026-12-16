import { assert, bytes, hex, json, random } from './common.js'
import { normalizeUsername, usernameError } from '../public/username.js'
import { davProofFor } from '../public/password.js'

const cookieName = '__Host-qili'
const lifetime = 14 * 86400
const cookie = (token, age) => cookieName + '=' + token + '; Max-Age=' + age + '; Path=/; HttpOnly; SameSite=Strict; Secure'
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validDevice = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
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
  const found = await env.DB.prepare(`SELECT o.username,s.digest,o.epoch,o.davVerifier IS NOT NULL AS sharedLogin,
    0 AS deviceSession FROM owner o JOIN sessions s ON s.epoch=o.epoch
    WHERE s.digest=?1 AND s.expires>?2
    UNION ALL SELECT o.username,s.digest,o.epoch,1,1 FROM owner o
    JOIN device_sessions s ON s.epoch=o.epoch JOIN devices d ON d.id=s.deviceId
    WHERE s.digest=?1 AND s.expires>?2 AND o.davVerifier IS NOT NULL`)
    .bind(await mac(env,'session',token), Date.now()).first()
  if (!found) return null
  return {...found,sharedLogin:!!found.sharedLogin,deviceSession:!!found.deviceSession}
}
async function issueSession(env, epoch, deviceId = null, body = {}) {
  const token = random()
  const digest = await mac(env,'session',token)
  const expires = Date.now()+lifetime*1000
  if (deviceId) {
    const issued = await env.DB.prepare(`INSERT INTO device_sessions(digest,epoch,expires,deviceId)
      SELECT ?,o.epoch,?,d.id FROM owner o JOIN devices d ON d.id=?
      WHERE o.epoch=? AND o.davVerifier IS NOT NULL RETURNING epoch`)
      .bind(digest,expires,deviceId,epoch).first()
    assert(issued,401,'设备授权已失效')
  } else {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires<=? OR epoch<?').bind(Date.now(),epoch),
      env.DB.prepare('INSERT INTO sessions(digest,epoch,expires) VALUES(?,?,?)').bind(digest,epoch,expires),
    ])
  }
  return json(body,200,{'Set-Cookie':cookie(token,lifetime)})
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

export async function davIdentity(request,env) {
  const auth = request.headers.get('Authorization')
  if (!auth || !/^Basic /i.test(auth) || auth.length > 2048) return null
  let decoded
  try {
    const raw = Uint8Array.from(atob(auth.slice(6)), ch => ch.charCodeAt(0))
    decoded = new TextDecoder('utf-8', {fatal:true}).decode(raw)
  } catch { return null }
  const sep = decoded.indexOf(':')
  const username = normalizeUsername(decoded.slice(0,sep)), password = decoded.slice(sep+1)
  if (sep <= 0 || usernameError(username) || !password) return null
  const device = validDevice(password) ? await mac(env,'device',password) : null
  const row = await env.DB.prepare(`SELECT o.username,o.davVerifier,d.id AS deviceId
    FROM owner o LEFT JOIN devices d ON d.digest=? WHERE o.id=1`).bind(device).first()
  if (row?.deviceId && row.username === username) return {username,kind:'device'}
  if (!row?.davVerifier) return null
  const key = await attemptKey(env, request, 'dav-login')
  if (username === row.username) {
    const proof = await davProofFor(username,password,await mac(env,'kdf','v1'))
    if (await verify(env,'dav-password',proof,row.davVerifier)) return {username,kind:'web'}
  }
  await strike(env,key)
  return null
}

export async function credentials(env,request,action,data,user) {
  const db = env.DB
  const username = normalizeUsername(data.username)
  const {password} = data
  if (action === 'logout') {
    if (user) await db.prepare(user.deviceSession ? 'DELETE FROM device_sessions WHERE digest=?' :
      'DELETE FROM sessions WHERE digest=?').bind(user.digest).run()
    return json({},200,{'Set-Cookie':cookie('',0)})
  }
  if (action === 'devices' || action === 'revoke') {
    assert(!user.deviceSession,403,'管理设备授权请先用网页密码登录')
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
  const row = await db.prepare('SELECT username,verifier,epoch,davVerifier FROM owner WHERE id=1').first()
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
    if (action === 'login' && row?.davVerifier && row.username === username && validDevice(data.device)) {
      const device = await db.prepare('SELECT id FROM devices WHERE digest=?')
        .bind(await mac(env,'device',data.device)).first()
      if (device) return issueSession(env,row.epoch,device.id)
    }
    await strike(env,key)
    assert(false,401,'用户名或密码不正确')
  }
  if (action === 'sharing') {
    assert(typeof data.enabled === 'boolean',400,'请选择是否允许密码通用')
    assert(!data.enabled || validDigest(data.davProof) && data.davProof !== password,400,'请重新输入当前网页密码')
    const verifier = data.enabled ? await mac(env,'dav-password',data.davProof) : null
    const changed = await db.prepare(`UPDATE owner SET davVerifier=? WHERE id=1 AND epoch=?
      AND (davVerifier IS NOT NULL) != ? RETURNING epoch`).bind(verifier,row.epoch,+data.enabled).first()
    assert(changed,409,'设置已变化，请刷新页面')
    const body = {sharedLogin:data.enabled,deviceSession:false}
    return user.deviceSession ? issueSession(env,changed.epoch,null,body) : json(body)
  }
  if (action === 'password') {
    assert(!row.davVerifier || validDigest(data.davProof) && data.davProof !== password,409,
      '密码通用设置已变化，请刷新页面再修改密码')
    const next = row.davVerifier ? await mac(env,'dav-password',data.davProof) : null
    const changed = await db.prepare(`UPDATE owner SET verifier=?,davVerifier=?,epoch=epoch+1
      WHERE id=1 AND epoch=? AND davVerifier IS ? RETURNING epoch`)
      .bind(await mac(env,'web',password),next,row.epoch,row.davVerifier).first()
    assert(changed,409,'账号已更新，请重新登录')
    return issueSession(env,changed.epoch)
  }
  return issueSession(env,row.epoch)
}
