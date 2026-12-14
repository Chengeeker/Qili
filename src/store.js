import { assert, bytes, MiB, parseInput } from './common.js'
import { singleEvent, summary } from './ical.js'

const columns = 'href,uid,ics,etag,modified'
const clear = 'uid=NULL,ics=NULL,etag=NULL,preview=NULL,modified=?'
const tag = () => '"' + crypto.randomUUID() + '"'
const hasTag = (header, etag, weak=false) => header.split(',').some(value =>
  (weak ? value.trim().replace(/^W\//, '') : value.trim()) === etag || value.trim() === '*')
function preconditions(old, {ifMatch, ifNoneMatch}) {
  if (ifMatch != null) assert(old && hasTag(ifMatch, old.etag), 412, '日程已被修改，请刷新')
  if (ifNoneMatch != null) assert(!old || !hasTag(ifNoneMatch, old.etag, true), 412, '日程已存在')
}

export function checked(entry) {
  assert(bytes(entry.ics).length <= MiB / 2, 413, '单条日程及其重复例外不能超过 512 KiB')
  return entry
}
function preview(ics) {
  const value = summary(ics)
  return value ? JSON.stringify(value) : null
}

export class CalendarStore {
  constructor(db) { this.db = db }

  async calendars() {
    const {results} = await this.db.prepare('SELECT id,name,color,readonly,version FROM calendars WHERE enabled=1 ORDER BY readonly').all()
    return results.map(row => ({...row, readonly:!!row.readonly}))
  }
  async get(id, href) {
    return this.db.prepare('SELECT ' + columns + ' FROM events WHERE calendar=? AND href=? AND uid IS NOT NULL').bind(id,href).first()
  }
  async list(id, withTimes=false) {
    const times = withTimes ? ",json_extract(preview,'$.start') AS starts,json_extract(preview,'$.end') AS ends" : ''
    return (await this.db.prepare('SELECT ' + columns + times + ' FROM events WHERE calendar=? AND uid IS NOT NULL').bind(id).all()).results
  }
  async changes(id, since, until) {
    return (await this.db.prepare('SELECT ' + columns + ', uid IS NULL AS deleted FROM events WHERE calendar=? AND version>? AND version<=? ORDER BY version').bind(id,since,until).all()).results
  }

  async put(id, href, ics, conditions={}) {
    assert(id === 'personal', 403, '该日历只读')
    const old = await this.get(id, href)
    preconditions(old, conditions)
    const entry = checked(parseInput(() => singleEvent(ics)))
    const {uid} = entry
    assert(!old || old.uid === uid, 403, '不能更换已有日程的 UID')
    const etag = tag()
    // Compare the observed version inside the write itself, including creates
    // on previously deleted paths. A concurrent writer cannot be overwritten.
    const row = await this.db.prepare(`
      INSERT OR IGNORE INTO events(calendar,href,uid,ics,etag,modified,preview)
      VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(calendar,href) DO UPDATE SET uid=excluded.uid,ics=excluded.ics,
        etag=excluded.etag,modified=excluded.modified,preview=excluded.preview
      WHERE events.etag IS ? RETURNING href`)
      .bind(id,href,uid,ics,etag,Date.now(),preview(ics),old?.etag ?? null)
      .first().catch(err => {
        if (!String(err).includes('UNIQUE constraint failed')) throw err
        return null
      })
    if (!row) {
      const conflict = await this.db.prepare('SELECT href FROM events WHERE calendar=? AND uid=?').bind(id,uid).first()
      if (conflict && conflict.href !== href) {
        throw Object.assign(new Error('日程 UID 已存在'), {status:403, conflictHref:conflict.href})
      }
      assert(false,412,'日程已变更，请刷新后再试')
    }
    return {created:!old,etag}
  }
  async remove(id,href,conditions={}) {
    assert(id === 'personal',403,'该日历只读')
    const old = await this.get(id,href)
    preconditions(old, conditions)
    assert(old,404,'找不到日程')
    const row = await this.db.prepare('UPDATE events SET ' + clear + ' WHERE calendar=? AND href=? AND etag=? RETURNING href')
      .bind(Date.now(),id,href,old.etag).first()
    assert(row,412,'日程已变更，请刷新后再试')
  }
  async import(entries) {
    if (!entries.length) return {added:0, skipped:0}
    const stmt = this.db.prepare(`INSERT INTO events(calendar,href,uid,ics,etag,modified,preview)
      VALUES('personal',?,?,?,?,?,?) ON CONFLICT(calendar,uid) DO NOTHING RETURNING href`)
    const result = await this.db.batch(entries.map(entry => {
      const {uid,ics} = checked(entry)
      return stmt.bind(crypto.randomUUID()+'.ics',uid,ics,tag(),Date.now(),entry.summary ? JSON.stringify(entry.summary) : null)
    }))
    const added = result.filter(r => r.results.length > 0).length
    return {added, skipped:entries.length - added}
  }

  // The revision gate invalidates slow refreshes if the user disconnects,
  // changes the feed, or another refresh wins before this transaction.
  async replaceFeed(previous, encrypted, entries, httpETag) {
    const db = this.db, revision = crypto.randomUUID(), now = Date.now()
    const gate = '(SELECT revision FROM subscription WHERE id=1)=?'
    const batch = [
      db.prepare('UPDATE subscription SET revision=?,encrypted=?,lastSync=?,error=NULL,httpETag=? WHERE id=1 AND revision=? RETURNING id')
        .bind(revision,encrypted,encrypted ? now : null,httpETag,previous),
      db.prepare('UPDATE calendars SET enabled=? WHERE id=\'google\' AND ' + gate).bind(encrypted ? 1 : 0,revision),
    ]
    if (entries) {
      const old = new Map((await this.list('google')).map(item => [item.uid,item]))
      const insert = db.prepare(`INSERT INTO events(calendar,href,uid,ics,etag,modified,preview)
        SELECT 'google',?,?,?,?,?,? WHERE ` + gate + `
        ON CONFLICT(calendar,href) DO UPDATE SET ics=excluded.ics,etag=excluded.etag,
           modified=excluded.modified,preview=excluded.preview`)
      for (const entry of entries) {
        const {uid,ics} = checked(entry)
        const current = old.get(uid)
        old.delete(uid)
        if (current?.ics === ics) continue
        batch.push(insert.bind(current?.href ?? crypto.randomUUID()+'.ics',uid,ics,tag(),now,entry.summary ? JSON.stringify(entry.summary) : null,revision))
      }
      const drop = db.prepare("UPDATE events SET " + clear + " WHERE calendar='google' AND href=? AND " + gate)
      for (const item of old.values()) batch.push(drop.bind(now,item.href,revision))
    }
    const [first] = await db.batch(batch)
    assert(first.results.length,409,'订阅已更新，请刷新')
  }
}
