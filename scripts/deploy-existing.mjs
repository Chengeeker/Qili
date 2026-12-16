// Opt-in deployment for an existing Worker whose settings are kept out of Git.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const placeholder = '00000000-0000-0000-0000-000000000000'
const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function existingConfig(template, env) {
  const config = structuredClone(template)
  const db = config.d1_databases?.find(item => item.binding === 'DB')
  const id = env.QILI_D1_ID?.trim()
  if (!db || !id || id === placeholder || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))
    throw new Error('请为现有 DB 绑定配置有效的 QILI_D1_ID')
  if (db.database_id !== placeholder && db.database_id !== id)
    throw new Error('仓库中的 DB 已指向其他数据库，已停止发布')
  db.database_id = id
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

function deploy() {
  const config = existingConfig(JSON.parse(readFileSync('wrangler.jsonc','utf8')),process.env)
  const file = 'wrangler.local.build.jsonc'
  const digest = migrationDigest(config.d1_databases.find(db => db.binding === 'DB').migrations_dir)
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 1 || args[0] !== '--dry-run')) throw new Error('不支持的发布参数')
  const dry = args.length === 1
  writeFileSync(file, JSON.stringify(config,null,2)+'\n', {mode:0o600,flag:'wx'})
  function wrangler(...args) {
    const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url))
    const result = spawnSync(process.execPath,[cli,...args,'--config',file],{stdio:'inherit'})
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
  if (!dry && digest !== process.env.QILI_MIGRATIONS_SHA256)
    wrangler('d1','migrations','apply','DB','--remote')
  wrangler('deploy','dist/index.js','--no-bundle',...(dry ? ['--dry-run'] : []))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) deploy()
