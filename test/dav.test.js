import test from 'node:test';
import assert from 'node:assert/strict';
import { SaxesParser } from 'saxes';
import { dav } from '../src/dav.js';

const home = '/dav/calendars/owner/';
const base = home + 'personal/';
const principal = '/dav/principals/owner/';
const origin = 'https://calendar.example';
const ns = 'xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"';
const make = (href, uid, date) => ({
  href, uid, etag: '"' + uid + '"', modified: Date.UTC(2026, 11, 1),
  ics: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Qili//Test//EN', 'BEGIN:VEVENT', 'UID:' + uid,
    'DTSTAMP:20261101T000000Z', 'DTSTART:' + date, 'DURATION:PT30M', 'SUMMARY:日程 & <test>',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'),
});
const a = make('a+1@cal.ics', 'a', '20261202T013000Z');
const b = make('b.ics', 'b', '20261203T010000Z');
const store = {
  async calendars() {
    return [
      { id: 'personal', name: '家 & 工作', readonly: false, color: '#147AFE', version: 8 },
      { id: 'google', name: 'Google', readonly: true, color: '#AABBCC', version: 1 },
    ];
  },
  async list(id) { assert.equal(id, 'personal'); return [a, b]; },
  async get(id, key) { return (await this.list(id)).find(item => item.href === key); },
  async changes(id, since, until) {
    assert.deepEqual([id, since, until], ['personal', 4, 8]);
    return [b, { href: 'old.ics', deleted: true }];
  },
};
const run = (method, path, body, headers, db = store) =>
  dav(new Request(origin + path, { method, headers, body }), 'owner', db);
const find = props => `<propfind ${ns}><prop>${props}</prop></propfind>`;
const sync = (token, limit = '') => `<sync-collection ${ns}><sync-token>${token}</sync-token>
  <sync-level>1</sync-level>${limit}<prop><getetag/></prop></sync-collection>`;
const query = filter => `<c:calendar-query ${ns}><prop><getetag/><c:calendar-data/></prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">${filter}</c:comp-filter>
  </c:comp-filter></c:filter></c:calendar-query>`;
async function xml(request, status = 207) {
  const res = await request;
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type'), /application\/xml/);
  const body = await res.text();
  new SaxesParser({ xmlns: true }).write(body).close();
  return body;
}

test('CalDAV discovery from server, current principal, home and collections', async () => {
  const redirect = await run('PROPFIND', '/.well-known/caldav');
  assert.equal(redirect.status, 307);
  assert.equal(redirect.headers.get('Location'), origin + '/dav/');
  for (const path of ['/', '/dav/', '/dav']) {
    const root = await xml(run('PROPFIND', path, find('<current-user-principal/>')));
    assert.ok(root.includes(principal));
  }
  const user = await xml(run('PROPFIND', principal, find('<c:calendar-home-set/>')));
  assert.ok(user.includes(home));
  const props = find(`<displayname/><resourcetype/><current-user-privilege-set/><sync-token/>
    <supported-report-set/><c:supported-calendar-component-set/>
    <color:calendar-color xmlns:color="http://apple.com/ns/ical/"/>
    <x:getctag xmlns:x="http://calendarserver.org/ns/"/><other xmlns="urn:unknown"/>`);
  const list = await xml(run('PROPFIND', home, props, { Depth: '1' }));
  assert.equal(list.match(/<D:response>/g).length, 3);
  assert.equal(list.match(/<D:write\/>/g).length, 1);
  assert.ok(list.includes('家 &amp; 工作'));
  assert.ok(list.includes('urn:qili:sync:personal:8'));
  assert.ok(list.includes('name="VEVENT"'));
  assert.ok(list.includes('<D:sync-collection/>'));
  assert.ok(list.includes('#147AFEFF'));
  assert.ok(list.includes('<CS:getctag>8</CS:getctag>'));
  assert.ok(list.includes('<other xmlns="urn:unknown"/>'));
  assert.ok(list.includes('404 Not Found'));
  assert.doesNotMatch(await xml(run('PROPFIND', home)), /personal/);
  assert.match(await xml(run('PROPFIND', base, '', { Depth: 'infinity' }), 403), /propfind-finite-depth/);
});

test('Depth 1 and propname never leak calendar payloads or unrelated values', async () => {
  const data = await xml(run('PROPFIND', base, '', { Depth: '1' }));
  assert.ok(data.includes('<D:getetag>"a"</D:getetag>'));
  assert.doesNotMatch(data, /BEGIN:VCALENDAR/);
  const body = await xml(run('PROPFIND', base + a.href, `<propfind ${ns}><propname/></propfind>`));
  assert.ok(body.includes('<D:getetag/>'));
  assert.doesNotMatch(body, /"a"/);
});

test('calendar-query applies half-open VEVENT intervals and UID filters', async () => {
  const search = filter => run('REPORT', base, query(filter), { Depth: '1' });
  const data = await xml(search('<c:time-range start="20261202T014500Z" end="20261203T010000Z"/>'));
  assert.ok(data.includes('SUMMARY:日程 &amp; &lt;test&gt;'));
  assert.ok(data.includes('UID:a'));
  assert.doesNotMatch(data, /UID:b/);
  const byUid = await xml(search('<c:prop-filter name="UID"><c:text-match>B</c:text-match></c:prop-filter>'));
  assert.ok(byUid.includes('UID:b'));
  assert.doesNotMatch(byUid, /UID:a/);
  assert.match(await xml(search('<c:time-range start="20260231T010000Z"/>'), 403), /valid-filter/);
  assert.match(await xml(search('<c:prop-filter name="LOCATION"/>'), 403), /supported-filter/);
});

test('multiget handles encoded and absolute hrefs, reports absent keys and rejects crosses', async () => {
  const get = paths => run('REPORT', base, `<c:calendar-multiget ${ns}><prop><getetag/><c:calendar-data/></prop>
    ${paths.map(path => `<href>${path}</href>`).join('')}</c:calendar-multiget>`);
  const body = await xml(get([origin + base + encodeURIComponent(a.href), base + 'absent.ics']));
  assert.ok(body.includes('UID:a'));
  assert.doesNotMatch(body, /UID:b/);
  assert.match(body, /absent\.ics<\/D:href><D:status>HTTP\/1\.1 404/);
  assert.equal((await get(['https://external.example' + base + a.href])).status, 403);
  assert.equal((await get([home + 'google/b.ics'])).status, 403);
});

test('sync-collection handles initial sync, deletions, stale and foreign tokens and result limits', async () => {
  const start = await xml(run('REPORT', base, sync('')));
  assert.match(start, /urn:qili:sync:personal:8/);
  assert.equal(start.match(/<D:getetag>/g).length, 2);
  const delta = await xml(run('REPORT', base, sync('urn:qili:sync:personal:4')));
  assert.match(delta, /old\.ics<\/D:href><D:status>HTTP\/1\.1 404/);
  assert.match(delta, /"b"/);
  assert.doesNotMatch(delta, /"a"/);
  for (const token of ['foreign', 'urn:qili:sync:google:1', 'urn:qili:sync:personal:9']) {
    assert.match(await xml(run('REPORT', base, sync(token)), 403), /valid-sync-token/);
  }
  const limit = await xml(run('REPORT', base, sync('', '<limit><nresults>1</nresults></limit>')), 507);
  assert.match(limit, /number-of-matches-within-limits/);
});

test('GET and HEAD preserve exact iCalendar bytes and HTTP validators', async () => {
  const path = base + encodeURIComponent(a.href);
  const res = await run('GET', path);
  assert.equal(await res.text(), a.ics);
  assert.equal(res.headers.get('etag'), a.etag);
  const head = await run('HEAD', path);
  assert.equal(await head.text(), '');
  assert.equal(+head.headers.get('content-length'), Buffer.byteLength(a.ics));
  assert.equal((await run('GET', path, undefined, { 'If-None-Match': 'W/"a"' })).status, 304);
  assert.equal((await run('GET', path, undefined, { 'If-Match': '"b"' })).status, 412);
  assert.equal((await run('GET', base + 'absent.ics')).status, 404);
});

test('PUT and DELETE forward atomic conditions, enforce read-only calendars and surface UID collisions', async () => {
  const db = {
    ...store,
    async put(id, name, payload, condition) {
      assert.deepEqual([id, name, payload], ['personal', a.href, a.ics]);
      if (condition.ifMatch === '"stale"') throw { status: 412 };
      if (condition.ifMatch === '"conflict"') throw { status: 409, conflictHref: b.href };
      assert.deepEqual(condition, { ifMatch: null, ifNoneMatch: '*' });
      return { created: true, etag: a.etag };
    },
    async remove(id, name, condition) {
      assert.deepEqual([id, name, condition], ['personal', a.href, { ifMatch: a.etag, ifNoneMatch: null }]);
    },
  };
  const put = headers => run('PUT', base + a.href, a.ics, headers, db);
  const created = await put({ 'If-None-Match': '*' });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('etag'), a.etag);
  assert.equal((await put({ 'If-Match': '"stale"' })).status, 412);
  assert.match(await xml(put({ 'If-Match': '"conflict"' }), 403), /no-uid-conflict.*b\.ics/);
  assert.equal((await run('DELETE', base + a.href, '', { 'If-Match': a.etag }, db)).status, 204);
  for (const method of ['DELETE', 'PUT']) {
    assert.equal((await run(method, home + 'google/' + a.href, '')).status, 403);
    assert.equal((await run(method, base, '')).status, 405);
  }
});

test('path scoping and XML body validation fail closed', async () => {
  assert.equal((await run('PROPFIND', '/dav/calendars/other/')).status, 404);
  assert.equal((await run('GET', base + 'evil%2Fx.ics')).status, 400);
  assert.equal((await run('GET', base + '%FF.ics')).status, 400);
  assert.equal((await run('PUT', base + a.href, 'x'.repeat(512 * 1024 + 1))).status, 413);
  assert.equal((await run('REPORT', base, '<bad>')).status, 400);
  assert.equal((await run('PROPFIND', base, '<!DOCTYPE p><propfind xmlns="DAV:"/>')).status, 400);
});
