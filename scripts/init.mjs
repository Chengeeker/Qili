import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'

const [databaseId, name='qili', databaseName='qili-data'] = process.argv.slice(2)
if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(databaseId) ||
    databaseId === '00000000-0000-0000-0000-000000000000' ||
    !/^[a-z][a-z0-9-]{0,61}$/.test(name) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(databaseName)) {
  throw new Error('用法：node scripts/init.mjs <D1 数据库 UUID> [Worker 名称] [D1 数据库名称]')
}
const paths = ['.local/secrets.json','.local/setup.txt','wrangler.local.jsonc']
if (paths.some(p => existsSync(p))) throw new Error('已有配置，请保留原密钥并检查本机文件')
mkdirSync('.local',{recursive:true,mode:0o700})
const config = JSON.parse(readFileSync('wrangler.jsonc','utf8'))
const db = config.d1_databases?.find(item => item.binding === 'DB')
if (!db) throw new Error('请检查 wrangler.jsonc，栖历需要一个名为 DB 的 D1 绑定')
config.name = name
db.database_id = databaseId
db.database_name = databaseName
const keys = { SECRET_KEY:randomBytes(32).toString('hex'), SETUP_TOKEN:randomBytes(24).toString('base64url') }
for (const [i,value] of [JSON.stringify(keys),keys.SETUP_TOKEN,JSON.stringify(config,null,2)].entries()) {
  writeFileSync(paths[i],value+'\n',{mode:0o600,flag:'wx'})
}
console.log('配置已生成，首次登录请查看 .local/setup.txt。请妥善离线保管 .local/secrets.json。')
