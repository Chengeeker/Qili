import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { existingConfig, migrationDigest } from '../scripts/deploy-existing.mjs'

const template = {name:'calendar', d1_databases:[{binding:'DB',database_id:'00000000-0000-0000-0000-000000000000'}]}
const env = {QILI_D1_ID:randomUUID(),QILI_DOMAIN:'calendar.example.com',QILI_ZONE:'example.com'}

test('existing Worker keeps the template untouched and only injects the selected binding and domain', () => {
  const original = structuredClone(template)
  const config = existingConfig(template,{...env, SECRET_KEY:'never-copy'})
  assert.deepEqual(template,original)
  assert.equal(config.d1_databases[0].database_id,env.QILI_D1_ID)
  assert.deepEqual(config.routes,[{pattern:env.QILI_DOMAIN,zone_name:env.QILI_ZONE,custom_domain:true}])
  assert.ok(!JSON.stringify(config).includes('never-copy'))
  assert.equal(existingConfig(template,{QILI_D1_ID:env.QILI_D1_ID}).routes,undefined)
})

test('missing, conflicting and malformed production settings stop the deployment', () => {
  for (const QILI_D1_ID of [undefined,'',template.d1_databases[0].database_id,'bad'])
    assert.throws(() => existingConfig(template,{...env,QILI_D1_ID}))
  for (const QILI_DOMAIN of ['https://calendar.example.com','calendar.example.com/path','notexample.com','*.example.com',''])
    assert.throws(() => existingConfig(template,{...env,QILI_DOMAIN}))
  assert.throws(() => existingConfig(existingConfig(template,env),env),/路由/)
  assert.throws(() => existingConfig(existingConfig(template,env),{...env,QILI_D1_ID:randomUUID()}),/其他数据库/)
})

test('unchanged SQL skips D1 only with a verified digest, failed migrations block publishing',t => {
  const cwd = mkdtempSync(join(tmpdir(),'qili-existing-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const path = f => join(cwd,f)
  mkdirSync(path('scripts'))
  cpSync('scripts/deploy-existing.mjs',path('scripts/deploy-existing.mjs'))
  mkdirSync(path('node_modules/wrangler/bin'),{recursive:true})
  writeFileSync(path('node_modules/wrangler/bin/wrangler.js'),`
    console.log(process.argv.slice(2).join(' '))
    if (process.argv[2] === 'd1' && process.env.FAIL) process.exit(2)
  `)
  writeFileSync(path('wrangler.jsonc'),JSON.stringify(template))
  mkdirSync(path('migrations'))
  writeFileSync(path('migrations/0001.sql'),'SELECT 1;\n')
  const digest = migrationDigest(path('migrations'))
  const run = (vars,...args) => {
    rmSync(path('wrangler.local.build.jsonc'),{force:true})
    return spawnSync(process.execPath,['scripts/deploy-existing.mjs',...args],
      {cwd,env:{...process.env,...env,QILI_MIGRATIONS_SHA256:'',FAIL:'',...vars},encoding:'utf8'})
  }
  const verified = {QILI_MIGRATIONS_SHA256:digest}
  const normal = run(verified)
  assert.equal(normal.status,0,normal.stderr)
  assert.match(normal.stdout,/^deploy dist\/index.js --no-bundle --config wrangler.local.build.jsonc/)
  assert.doesNotMatch(normal.stdout,/d1 migrations/)
  assert.match(run({}).stdout,/d1 migrations apply DB --remote.*\ndeploy /)
  writeFileSync(path('migrations/0002.sql'),'SELECT 2;\n')
  const failed = run({...verified,FAIL:'yes'})
  assert.equal(failed.status,2)
  assert.doesNotMatch(failed.stdout,/deploy dist/)
  const dry = run({},'--dry-run')
  assert.match(dry.stdout,/--dry-run/)
  assert.doesNotMatch(dry.stdout,/--remote/)
})
