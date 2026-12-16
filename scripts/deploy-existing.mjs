// Opt-in deployment for an existing Worker whose settings are kept out of Git.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const placeholder = '00000000-0000-0000-0000-000000000000'
const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

// New installations use a matching Worker and D1 name. Keep the template's
// own names for sites installed before this convention was introduced.
export function installationNames(name) {
  if (typeof name !== 'string' || !/^[a-z](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(name))
    throw new Error('Worker 名称限 1～58 位小写字母、数字和连字符，须以字母开头，不能以连字符结尾')
  return {name, databaseName:name + '-data'}
}

export function existingConfig(template, env) {
  const config = structuredClone(template)
  const db = config.d1_databases?.find(item => item.binding === 'DB')
  const id = env.QILI_D1_ID?.trim()
  if (!db || !id || id === placeholder || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))
    throw new Error('请为现有 DB 绑定配置有效的 QILI_D1_ID')
  if (db.database_id !== placeholder && db.database_id !== id)
    throw new Error('仓库中的 DB 已指向其他数据库，已停止发布')
  db.database_id = id
  if (env.QILI_WORKER_NAME) {
    const names = installationNames(env.QILI_WORKER_NAME)
    config.name = names.name
    db.database_name = names.databaseName
  }
  const domain = env.QILI_DOMAIN?.trim().toLowerCase()
  const zone = env.QILI_ZONE?.trim().toLowerCase()
  if (domain || zone) {
    if (!domain || !zone || !hostname.test(domain) || !hostname.test(zone) ||
        (domain !== zone && !domain.endsWith('.' + zone)))
      throw new Error('请核对 QILI_DOMAIN 和 QILI_ZONE，不要包含协议、路径或端口')
    if (config.route || config.routes?.length)
      throw new Error('仓库已配置路由，已停止发布以免覆盖')
    config.routes = [{pattern:domain,zone_name:zone,custom_domain:true}]
  }
  return config
}

// A pre-verified migration set allows routine deployments without D1 edit access.
// Any SQL change invalidates the receipt and requires a successful migration.
export function migrationDigest(dir = 'migrations') {
  const hash = createHash('sha256')
  const files = readdirSync(dir).filter(name => name.endsWith('.sql')).sort()
  if (!files.length) throw new Error('未找到数据库迁移文件')
  for (const name of files) {
    const sql = readFileSync(resolve(dir,name),'utf8').replaceAll('\r\n','\n')
    hash.update(JSON.stringify([name,sql]))
  }
  return hash.digest('hex')
}

// GitHub Actions is restricted to an already initialized Worker. A migration
// receipt never authorizes writing to D1 or creating a new database.
export async function checkActionsTarget(config, digest, env, request = fetch) {
  const account = env.CLOUDFLARE_ACCOUNT_ID
  const token = env.CLOUDFLARE_API_TOKEN
  if (!/^[0-9a-f]{32}$/i.test(account ?? '') || !token?.trim())
    throw new Error('请检查 GitHub 生产环境的 Cloudflare 账号和令牌')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(config.name ?? '') || config.route || config.routes?.length)
    throw new Error('Actions 发布只更新已有 Worker，域名请在 Cloudflare 控制台管理')
  if (digest !== env.QILI_MIGRATIONS_SHA256)
    throw new Error('数据库迁移有变化。请先备份、执行并确认迁移，再更新 QILI_MIGRATIONS_SHA256')
  const expected = config.d1_databases.find(db => db.binding === 'DB').database_id
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${config.name}/settings`
  const res = await request(url, {
    headers: {Authorization:`Bearer ${token}`}, redirect:'error', signal:AbortSignal.timeout(20000)
  })
  const data = await res.json().catch(() => null)
  const bindings = data?.result?.bindings
  if (!res.ok || !data?.success || !Array.isArray(bindings))
    throw new Error(`无法核对已有 Worker（HTTP ${res.status}），请检查目标名称与令牌范围`)
  const db = bindings.find(item => item.name === 'DB' && item.type === 'd1')
  if (!db || db.id !== expected)
    throw new Error('线上 DB 绑定与 QILI_D1_ID 不一致，已停止发布')
  if (!bindings.some(item => item.name === 'SECRET_KEY' && item.type === 'secret_text'))
    throw new Error('线上 Worker 缺少 SECRET_KEY，已停止发布')
}

async function deploy() {
  const config = existingConfig(JSON.parse(readFileSync('wrangler.jsonc','utf8')),process.env)
  const file = 'wrangler.local.build.jsonc'
  const digest = migrationDigest(config.d1_databases.find(db => db.binding === 'DB').migrations_dir)
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && !['--dry-run','--actions'].includes(args[0])))
    throw new Error('不支持的发布参数')
  const dry = args[0] === '--dry-run'
  const actions = args[0] === '--actions'
  if (actions) await checkActionsTarget(config,digest,process.env)
  writeFileSync(file, JSON.stringify(config,null,2)+'\n', {mode:0o600,flag:'wx'})
  function wrangler(...args) {
    const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url))
    const result = spawnSync(process.execPath,[cli,...args,'--config',file],{stdio:'inherit'})
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
  if (!dry && !actions && digest !== process.env.QILI_MIGRATIONS_SHA256)
    wrangler('d1','migrations','apply','DB','--remote')
  const flags = actions ? ['--keep-vars','--message',`GitHub Actions ${process.env.GITHUB_SHA}`] : []
  wrangler('deploy','dist/index.js','--no-bundle',...flags,...(dry ? ['--dry-run'] : []))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await deploy()
