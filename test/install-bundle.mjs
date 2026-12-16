// CI rehearsal. The API is simulated, but Wrangler really applies every migration
// to a disposable local D1 and reads the generated configuration and secrets.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installationNames, placeholder } from '../scripts/deploy-existing.mjs'
import { install } from '../scripts/install.mjs'

const template = JSON.parse(readFileSync('wrangler.jsonc','utf8'))
template.d1_databases.find(db => db.binding === 'DB').database_id = placeholder
template.workers_dev = true
delete template.route
delete template.routes
const {name,databaseName} = installationNames('calendar-ci')
const env = {
  QILI_WORKER_NAME:name, CLOUDFLARE_ACCOUNT_ID:randomBytes(16).toString('hex'),
  QILI_SETUP_TOKEN:randomBytes(24).toString('hex'), QILI_INSTALL_TOKEN:randomBytes(32).toString('hex')
}
const worker = {id:randomBytes(16).toString('hex'),name}
const db = {name:databaseName,uuid:randomUUID()}
let reserved = false
async function request(url,{method}) {
  const route = method + ' ' + new URL(url).pathname.split(env.CLOUDFLARE_ACCOUNT_ID)[1]
  const ok = result => Response.json({success:true,result})
  switch (route) {
    case 'GET /workers/workers/' + name:
      return reserved ? ok(worker) : Response.json({success:false,errors:[{code:10007}]},{status:404})
    case 'GET /workers/subdomain': return ok({subdomain:'local'})
    case 'GET /d1/database': return ok([])
    case 'POST /workers/workers': reserved = true; return ok(worker)
    case 'POST /d1/database': return ok(db)
    case 'GET /workers/scripts/' + name + '/settings':
      return ok({bindings:[{name:'DB',type:'d1',id:db.uuid},
        {name:'SECRET_KEY',type:'secret_text'},{name:'SETUP_TOKEN',type:'secret_text'}]})
    default: throw new Error('Unexpected provisioning request')
  }
}
const state = mkdtempSync(join(tmpdir(),'qili-rehearsal-'))
const exec = args => execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args],
  {encoding:'utf8',timeout:120000,env:{...process.env,WRANGLER_SEND_METRICS:'false'}})
const executed = []
function wrangler(args) {
  const config = args[args.indexOf('--config')+1]
  if (args[0] === 'd1') {
    assert.ok(args.includes('--remote'))
    exec([...args.map(arg => arg === '--remote' ? '--local' : arg),'--persist-to',state])
    const rows = exec(['d1','execute','DB','--local','--persist-to',state,'--config',config,'--json',
      '--command','SELECT davVerifier FROM owner LIMIT 0; SELECT count(*) AS devices FROM device_sessions;'])
    assert.match(rows,/"devices"\s*:\s*0/)
  } else {
    assert.equal(args[0],'deploy')
    const output = exec([...args,'--dry-run'])
    assert.match(output,/calendar-ci-data/)
    assert.ok(!output.includes(env.QILI_SETUP_TOKEN))
  }
  executed.push(args[0])
}
try {
  const site = await install({env,template,request,wrangler})
  assert.deepEqual(executed,['d1','deploy'])
  assert.equal(site.databaseName,databaseName)
  console.log('Fresh install rehearsal passed: local schema, existing bundle, dry-run upload.')
} finally {
  rmSync(state,{recursive:true,force:true})
}
