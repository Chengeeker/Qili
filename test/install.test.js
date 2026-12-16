import { strict as assert } from 'node:assert'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import test from 'node:test'
import { migrationDigest, placeholder } from '../scripts/deploy-existing.mjs'
import { install } from '../scripts/install.mjs'

const json = path => JSON.parse(readFileSync(path,'utf8'))
const template = json('wrangler.jsonc')
// A deployed fork can already have its own database ID in the checked-in file.
template.d1_databases.find(db => db.binding === 'DB').database_id = placeholder
template.workers_dev = true
delete template.route
delete template.routes
const inside = (dir,file) => {
  const path = relative(dir,file)
  return !isAbsolute(path) && path.split(sep)[0] !== '..'
}
const ok = result => Response.json({success:true,result})
const failure = (status,code) => Response.json({success:false,errors:[{code}]},{status})

function fixture(t,options = {}) {
  const env = {
    CLOUDFLARE_ACCOUNT_ID:randomBytes(16).toString('hex'),
    QILI_INSTALL_TOKEN:'cfat_' + randomBytes(32).toString('hex'),
    QILI_SETUP_TOKEN:randomBytes(24).toString('hex'),
    QILI_WORKER_NAME:'qili'
  }
  const worker = {id:randomBytes(16).toString('hex'),name:'qili'}
  const database = {uuid:randomUUID(),name:'qili-data'}
  let created = false, databaseExists = options.database
  const writes = [], commands = [], files = new Set()
  const state = {env,writes,commands}
  t.after(() => {
    for (const path of files) assert.equal(existsSync(path),false,'temporary file was not removed')
  })

  async function request(input,init) {
    const req = new Request(input,init)
    const url = new URL(req.url)
    const base = '/client/v4/accounts/' + env.CLOUDFLARE_ACCOUNT_ID
    assert.equal(url.origin,'https://api.cloudflare.com')
    assert.ok(url.pathname.startsWith(base + '/'))
    assert.equal(req.headers.get('authorization'),'Bearer ' + env.QILI_INSTALL_TOKEN)
    const route = req.method + ' ' + url.pathname.slice(base.length)
    if (req.method !== 'GET') writes.push(route)
    switch (route) {
      case 'GET /workers/workers/qili':
        if (options.error) return failure(...options.error)
        return created ? ok(options.replaced ? {...worker,id:randomUUID()} : worker) : failure(404,10007)
      case 'GET /workers/scripts/qili/settings':
        assert.deepEqual(commands,['d1','deploy'])
        return ok({bindings:[
          {name:'DB',type:'d1',id:options.wrongDB ? randomUUID() : database.uuid},
          {name:'SECRET_KEY',type:'secret_text'},
          {name:'SETUP_TOKEN',type:options.missingSecret ? 'plain_text' : 'secret_text'}
        ]})
      case 'GET /d1/database':
        assert.equal(url.searchParams.get('name'),database.name)
        return ok(databaseExists ? [database] : [])
      case 'GET /workers/subdomain':
        return options.unregistered && !state.registered
          ? failure(404,10007) : ok({subdomain:state.registered || 'existing'})
      case 'PUT /workers/subdomain':
        state.registered = (await req.json()).subdomain
        return ok({subdomain:state.registered})
      case 'POST /workers/workers':
        assert.equal((await req.json()).name,worker.name)
        if (created || options.conflict) return failure(409,10040)
        created = true
        return ok(worker)
      case 'POST /d1/database':
        assert.equal((await req.json()).name,database.name)
        if (databaseExists || options.dbConflict) return failure(400,7502)
        databaseExists = true
        return ok(database)
      default: assert.fail('Unexpected Cloudflare request: ' + route)
    }
  }

  function wrangler(args) {
    commands.push(args[0])
    const file = flag => {
      assert.ok(args.includes(flag))
      const path = args[args.indexOf(flag) + 1]
      files.add(path)
      return path
    }
    const config = json(file('--config'))
    assert.equal(config.name,worker.name)
    assert.equal(config.d1_databases.find(db => db.binding === 'DB').database_id,database.uuid)
    for (const value of [env.QILI_INSTALL_TOKEN,env.QILI_SETUP_TOKEN,env.QILI_SECRET_KEY].filter(Boolean))
      assert.ok(!JSON.stringify([config,args]).includes(value),'credential in config or arguments')
    if (args[0] === 'd1') {
      assert.ok(args.includes('migrations') && args.includes('apply') && args.includes('--remote'))
      if (options.migrationFailure) throw new Error('mock migration failed')
      return
    }
    assert.equal(args[0],'deploy')
    assert.ok(args.includes('dist/index.js') && args.includes('--no-bundle') && args.includes('--strict'))
    const path = file('--secrets-file')
    assert.ok(inside(tmpdir(),path) && !inside('public',path) && !inside('dist',path))
    const secrets = json(path)
    assert.deepEqual(Object.keys(secrets).sort(),['SECRET_KEY','SETUP_TOKEN'])
    assert.equal(secrets.SETUP_TOKEN,env.QILI_SETUP_TOKEN)
    assert.ok(secrets.SECRET_KEY.length >= 32 && secrets.SECRET_KEY !== secrets.SETUP_TOKEN)
    assert.notEqual(secrets.SECRET_KEY,env.QILI_INSTALL_TOKEN)
    if (env.QILI_SECRET_KEY) assert.equal(secrets.SECRET_KEY,env.QILI_SECRET_KEY)
    if (options.publishFailure) throw new Error('mock deploy failed')
  }
  state.run = (config = template) => install({env,template:structuredClone(config),request,wrangler})
  return state
}

test('first install creates an isolated calendar, cleans up secrets and rejects a repeat',async t => {
  const f = fixture(t)
  assert.deepEqual(await f.run(),{name:'qili',databaseName:'qili-data',digest:migrationDigest()})
  assert.deepEqual(f.writes.sort(),['POST /d1/database','POST /workers/workers'])
  assert.deepEqual(f.commands,['d1','deploy'])
  f.writes.length = f.commands.length = 0
  await assert.rejects(f.run)
  assert.deepEqual(f.writes,[])
  assert.deepEqual(f.commands,[])
})

test('preflight never treats an existing D1, denied request or unknown API error as missing',async t => {
  for (const options of [{database:true},{error:[403,10000]},{error:[404,12345]},{error:[500,10007]}]) {
    const f = fixture(t,options)
    await assert.rejects(f.run)
    assert.deepEqual(f.writes,[])
    assert.deepEqual(f.commands,[])
  }
})

test('missing credentials cannot reach provisioning',async t => {
  for (const key of ['CLOUDFLARE_ACCOUNT_ID','QILI_INSTALL_TOKEN','QILI_SETUP_TOKEN']) {
    const f = fixture(t)
    delete f.env[key]
    await assert.rejects(f.run)
    assert.deepEqual(f.writes,[])
    assert.deepEqual(f.commands,[])
  }
})

test('a Worker created concurrently cannot be taken over',async t => {
  const f = fixture(t,{conflict:true})
  await assert.rejects(f.run)
  assert.ok(f.writes.includes('POST /workers/workers'))
  assert.deepEqual(f.commands,[])
  const db = fixture(t,{dbConflict:true})
  await assert.rejects(db.run)
  assert.deepEqual(db.commands,[])
  const replaced = fixture(t,{replaced:true})
  await assert.rejects(replaced.run)
  assert.deepEqual(replaced.commands,['d1'])
})

test('real database IDs, invalid names and reused credentials stop before any write',async t => {
  const live = structuredClone(template)
  live.d1_databases[0].database_id = randomUUID()
  const original = fixture(t)
  await assert.rejects(original.run(live))
  assert.deepEqual(original.writes,[])
  for (const invalid of [{QILI_WORKER_NAME:'../qili'},{QILI_WORKER_NAME:'qili-'},
    {QILI_NEW_SUBDOMAIN:'https://example.net'},{QILI_SETUP_TOKEN:'short'}]) {
    const f = fixture(t)
    Object.assign(f.env,invalid)
    await assert.rejects(f.run)
    assert.deepEqual(f.writes,[])
  }
  const reused = fixture(t)
  reused.env.QILI_SETUP_TOKEN = reused.env.QILI_INSTALL_TOKEN
  await assert.rejects(reused.run)
  assert.deepEqual(reused.writes,[])
})

test('failed migrations block publication and failed uploads also clean up temporary secrets',async t => {
  const migration = fixture(t,{migrationFailure:true})
  await assert.rejects(migration.run)
  assert.deepEqual(migration.commands,['d1'])
  const upload = fixture(t,{publishFailure:true})
  await assert.rejects(upload.run)
  assert.deepEqual(upload.commands,['d1','deploy'])
})

test('a successful upload with a different DB or missing secret does not count as installed',async t => {
  for (const options of [{wrongDB:true},{missingSecret:true}]) {
    const f = fixture(t,options)
    await assert.rejects(f.run,/未能确认数据库和两项密钥绑定/)
    assert.deepEqual(f.commands,['d1','deploy'])
  }
})

test('a new workers.dev subdomain must be explicitly requested and cannot replace an existing one',async t => {
  const absent = fixture(t,{unregistered:true})
  await assert.rejects(absent.run)
  assert.deepEqual(absent.writes,[])
  const fresh = fixture(t,{unregistered:true})
  fresh.env.QILI_NEW_SUBDOMAIN = 'qili-test'
  fresh.env.QILI_SECRET_KEY = randomBytes(32).toString('hex')
  await fresh.run()
  assert.equal(fresh.registered,'qili-test')
  const existing = fixture(t)
  existing.env.QILI_NEW_SUBDOMAIN = 'different'
  // Rejecting the conflicting request and keeping the existing domain are both safe.
  const [result] = await Promise.allSettled([existing.run()])
  if (result.status === 'rejected') assert.deepEqual(existing.writes,[])
  else assert.equal(result.value.name,'qili')
  assert.ok(!existing.writes.includes('PUT /workers/subdomain'))
})
