import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { random } from '../src/common.js'

// Exercise production SQL including triggers, RETURNING and transaction rollback.
export function memoryEnv() {
  const db = new DatabaseSync(':memory:')
  const migrations = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file,migrations),'utf8'))
  }
  function prepare(sql, parameters=[]) {
    return {
      bind(...values) { return prepare(sql,values) },
      execute() { return {results:db.prepare(sql).all(...parameters)} },
      async first() { return db.prepare(sql).get(...parameters) ?? null },
      async all() { return this.execute() },
      async run() { return this.execute() },
    }
  }
  async function batch(statements) {
    db.exec('BEGIN')
    try {
      const rows = statements.map(s => s.execute())
      db.exec('COMMIT')
      return rows
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  return { DB:{prepare,batch}, SECRET_KEY:random(), SETUP_TOKEN:random(20) }
}
