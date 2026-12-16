// Bootstrap only. The regular release path never gets these provisioning credentials.
import { randomBytes, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existingConfig, installationNames, migrationDigest, placeholder } from './deploy-existing.mjs'

class InstallError extends Error {}

function check(ok, message) {
  if (!ok) throw new InstallError(message)
}

// A permission error, malformed response or network failure must never be taken
// as evidence that a name is free. Only documented "missing" errors qualify.
function cloudflare(account, token, request) {
  return async (path, label, {method='GET', body, missing=false} = {}) => {
    const res = await request('https://api.cloudflare.com/client/v4/accounts/' + account + path, {
      method, headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},
      body:JSON.stringify(body), redirect:'error', signal:AbortSignal.timeout(30000)
    })
    const data = await res.json().catch(() => null)
    const code = data?.errors?.[0]?.code
    if (missing && res.status === 404 && data?.success === false && code === 10007) return null
    if (!res.ok || data?.success !== true || !data.result) {
      const id = Number.isInteger(code) ? '，错误码 ' + code : ''
      const hint = res.status === 403 || res.status === 401 ? '，请检查安装令牌的权限和有效期'
        : code === 10040 || code === 7502 ? '，名称已被占用' : ''
      throw new InstallError(label + '失败（HTTP ' + res.status + id + '）' + hint)
    }
    return data.result
  }
}

export async function install({env, template, request = fetch, wrangler, progress = () => {}}) {
  let names
  try { names = installationNames(env.QILI_WORKER_NAME || 'qili') }
  catch (error) { throw new InstallError(error.message) }
  const {name, databaseName} = names
  const account = env.CLOUDFLARE_ACCOUNT_ID?.trim()
  const token = env.QILI_INSTALL_TOKEN?.trim()
  const setup = env.QILI_SETUP_TOKEN?.trim()
  const secret = env.QILI_SECRET_KEY?.trim() || randomBytes(32).toString('hex')
  const sub = env.QILI_NEW_SUBDOMAIN?.trim()
  check(/^[a-f0-9]{32}$/i.test(account ?? ''),'请在 qili-install 配置 CLOUDFLARE_ACCOUNT_ID')
  check(token && /^\S{20,}$/.test(token),'请在 qili-install 配置短期 QILI_INSTALL_TOKEN')
  check(setup && /^[\x21-\x7e]{32,256}$/.test(setup),'请设置 32～256 位随机可打印 ASCII 字符的 QILI_SETUP_TOKEN')
  check(/^[\x21-\x7e]{32,256}$/.test(secret),'自备的 QILI_SECRET_KEY 需为 32～256 位随机可打印 ASCII 字符')
  check(new Set([token, setup, secret, account]).size === 4,'各项凭据必须单独生成，不能复用')
  check(!sub || /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(sub),'新子域名只填 3～63 位小写前缀，不含点或协议')
  const [db] = template.d1_databases ?? []
  check(template.d1_databases?.length === 1 && db.binding === 'DB' && db.database_id === placeholder &&
    !template.route && !template.routes?.length && template.workers_dev === true,
    '首次安装只接受使用全零数据库占位符且未配置路由的栖历模板')
  const digest = migrationDigest(db.migrations_dir)
  const api = cloudflare(account,token,request)
  const workerPath = '/workers/workers/' + name
  const subdomainPath = '/workers/subdomain'

  progress('正在检查资源名称和 workers.dev 设置')
  const current = await api(workerPath,'查询 Worker',{missing:true})
  check(!current,'同名 Worker 已存在。此入口不会重装或更新已有站点')
  const databases = await api('/d1/database?name=' + databaseName,'查询 D1')
  check(Array.isArray(databases) && !databases.some(row => row.name === databaseName),
    '同名 D1 已存在。请改用未被占用的站点名称')
  const registered = await api(subdomainPath,'检查 workers.dev',{missing:true})
  if (!registered) {
    check(sub,'该账号尚未开通 workers.dev。请重新运行并填写 new_subdomain')
    const result = await api(subdomainPath,'注册 workers.dev',{method:'PUT',body:{subdomain:sub}})
    check(result.subdomain === sub,'无法确认新注册的 workers.dev 子域名')
  } else {
    check(typeof registered.subdomain === 'string' && registered.subdomain,'无法确认已有 workers.dev 子域名')
  }

  // Reserve the Worker using create-only POST, never Wrangler's create-or-update
  // operation on an unchecked name. Keep partial resources for the owner to inspect.
  const worker = await api('/workers/workers','新建 Worker',{
    method:'POST', body:{name,subdomain:{enabled:true,previews_enabled:false}}
  })
  check(worker.id && worker.name === name,'未能确认新建 Worker 的身份，已停止')
  progress('已新建 Worker，正在创建独立的 D1 数据库')
  const database = await api('/d1/database','新建 D1',{method:'POST',body:{name:databaseName}})
  check(database.name === databaseName && database.uuid,'未能确认新建 D1 的身份，已停止')
  const config = existingConfig(template,{QILI_WORKER_NAME:name,QILI_D1_ID:database.uuid})
  const file = 'wrangler.local.' + randomUUID() + '.jsonc'
  writeFileSync(file,JSON.stringify(config),{mode:0o600,flag:'wx'})
  try {
    progress('已创建 D1，正在初始化数据表')
    await wrangler(['d1','migrations','apply','DB','--remote','--force','--config',file])
    const reserved = await api(workerPath,'核对新站身份')
    check(reserved.id === worker.id && reserved.name === name,'Worker 身份已变化，拒绝发布')
    const dir = mkdtempSync(join(tmpdir(),'qili-install-'))
    const keys = join(dir,'keys.json')
    try {
      writeFileSync(keys, JSON.stringify({SECRET_KEY:secret,SETUP_TOKEN:setup}),{mode:0o600,flag:'wx'})
      progress('数据表已就绪，正在一次性发布网页、Worker 和运行时密钥')
      await wrangler(['deploy','dist/index.js','--no-bundle','--strict','--secrets-file',keys,'--config',file])
    } finally {
      unlinkSync(keys)
      rmdirSync(dir)
    }
  } finally {
    unlinkSync(file)
  }
  progress('正在核对线上数据库和密钥绑定')
  const {bindings} = await api('/workers/scripts/' + name + '/settings','核对已发布的 Worker')
  check(Array.isArray(bindings) &&
    bindings.some(b => b.name === 'DB' && b.type === 'd1' && b.id === database.uuid) &&
    ['SECRET_KEY','SETUP_TOKEN'].every(key => bindings.some(b => b.type === 'secret_text' && b.name === key)),
    '已发布，但未能确认数据库和两项密钥绑定。请在 Cloudflare 核对，勿重复安装')
  return {name,databaseName,digest}
}

function runWrangler(args) {
  const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url))
  // Secrets never enter command arguments, the artifact directory or raw action logs.
  const {QILI_INSTALL_TOKEN,QILI_SETUP_TOKEN,QILI_SECRET_KEY,...base} = process.env
  const child = spawnSync(process.execPath,[cli,...args],{
    stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:300000,
    env:{...base,CLOUDFLARE_API_TOKEN:QILI_INSTALL_TOKEN.trim(),CI:'true',WRANGLER_SEND_METRICS:'false'}
  })
  if (child.error || child.status !== 0) {
    const label = args[0] === 'd1' ? 'D1 建表失败，未上传 Worker' : '发布失败，请检查 Worker 的部署记录'
    const code = (child.stderr + child.stdout).match(/\bcode:\s*(\d{3,8})\b/i)?.[1]
    throw new InstallError(label + (code ? '（Cloudflare 错误码 ' + code + '）' : ''))
  }
}

async function main() {
  try {
    check(process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' && process.env.GITHUB_REF === 'refs/heads/main',
      '请在自己仓库的 main 分支运行一键安装')
    const template = JSON.parse(readFileSync('wrangler.jsonc','utf8'))
    const site = await install({env:process.env,template,wrangler:runWrangler,progress:console.log})
    const summary = [
      '## 栖历已发布',
      '1. 在 [Cloudflare 控制台](https://dash.cloudflare.com/) 打开 **Workers & Pages → ' + site.name + '**，点击访问。',
      '2. 用自己保存的 **QILI_SETUP_TOKEN** 填写初始化密钥并创建个人账号。',
      '3. 撤销临时安装令牌，移除安装环境中的临时凭据。日常更新请按部署指南单独授权。',
      '',
      '后续启用 Actions 更新时，在 D1 中查看 **' + site.databaseName + '** 的 ID。已应用的迁移摘要如下。',
      '', '~~~', site.digest, '~~~', ''
    ]
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary.join('\n'))
    console.log('安装完成，请在运行摘要中查看首次登录步骤。')
  } catch (err) {
    // Never echo arbitrary API responses, fetch errors, credentials or raw CLI logs.
    console.error('::error::' + (err instanceof InstallError ? err.message : '未能完成安装。请检查站点名称、网络及 Cloudflare 的资源状态。'))
    console.error('如创建过程已开始，请先在控制台核对资源。不会自动删除或覆盖已有资源。请及时撤销临时安装令牌。')
    process.exitCode = 1
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
