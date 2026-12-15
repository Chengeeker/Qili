import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

function installation(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'qili-install-'))
  t.after(() => rmSync(cwd, {recursive:true, force:true}))
  copyFileSync('wrangler.jsonc', join(cwd, 'wrangler.jsonc'))
  const run = (...args) => spawnSync(process.execPath, [resolve('scripts/init.mjs'), ...args],
    {cwd, encoding:'utf8'})
  return {run, read:file => readFileSync(join(cwd,file),'utf8'), cwd}
}

test('manual installation accepts custom names and preserves secrets on a second run', t => {
  const {run,read} = installation(t)
  const id = randomUUID()
  const first = run(id,'my-calendar','my-calendar-data')
  assert.equal(first.status,0)
  const config = JSON.parse(read('wrangler.local.jsonc'))
  const keys = JSON.parse(read('.local/secrets.json'))
  const db = config.d1_databases.find(item => item.binding === 'DB')
  assert.equal(config.name,'my-calendar')
  assert.equal(db.database_id,id)
  assert.equal(db.database_name,'my-calendar-data')
  assert.equal(db.migrations_dir,'migrations')
  assert.equal(read('wrangler.jsonc'),readFileSync('wrangler.jsonc','utf8'))
  assert.ok(keys.SECRET_KEY.length >= 32 && keys.SETUP_TOKEN.length >= 24)
  assert.ok(keys.SETUP_TOKEN === read('.local/setup.txt').trim())
  assert.ok(keys.SECRET_KEY !== keys.SETUP_TOKEN)
  for (const value of Object.values(keys)) {
    assert.ok(!(first.stdout + first.stderr + read('wrangler.local.jsonc')).includes(value))
  }
  const second = run(randomUUID())
  assert.equal(second.status,1)
  assert.match(second.stderr,/已有配置/)
  const saved = JSON.parse(read('.local/secrets.json'))
  assert.ok(Object.entries(keys).every(([name,value]) => saved[name] === value))
})

test('manual installation refuses the template ID before writing secrets', t => {
  const {run,cwd} = installation(t)
  assert.equal(run('00000000-0000-0000-0000-000000000000').status,1)
  assert.ok(!existsSync(join(cwd,'.local/secrets.json')))
  assert.ok(!existsSync(join(cwd,'wrangler.local.jsonc')))
})
