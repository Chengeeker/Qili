// Explicit opt-in only. Run with node test/live-dav.mjs against a test installation.
import { randomUUID } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { normalizeUsername, usernameError } from '../public/username.js';

let step = '检查 QILI_URL、QILI_USER 和 QILI_DEVICE';
let lastStatus;
function check(ok) {
  if (!ok) throw new Error('Unexpected response');
}

function parse(xml) {
  const parser = new SaxesParser({ xmlns: true });
  const rows = [];
  const data = {};
  let row, field;
  parser.on('doctype', () => check(false));
  parser.on('opentag', node => {
    if (node.uri !== 'DAV:') return;
    if (node.local === 'response') {
      row = {};
      rows.push(row);
    }
    if (['href', 'getetag', 'sync-token', 'status'].includes(node.local)) field = node.local;
  });
  parser.on('text', value => {
    if (!field) return;
    const record = row ?? data;
    record[field] = (record[field] ?? '') + value;
  });
  parser.on('closetag', node => {
    if (node.uri !== 'DAV:') return;
    if (node.local === 'response') row = null;
    if (node.local === field) field = null;
  });
  parser.write(xml).close();
  return { token: data['sync-token']?.trim(), rows };
}

async function run() {
  const { QILI_URL, QILI_DEVICE } = process.env;
  const QILI_USER = normalizeUsername(process.env.QILI_USER);
  const url = new URL(QILI_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  check(url.protocol === 'https:' || (local && url.protocol === 'http:'));
  check(!url.username && !url.password && !url.search && !url.hash && ['/', '/dav', '/dav/'].includes(url.pathname));
  check(!usernameError(QILI_USER) && QILI_DEVICE);
  const authorization = 'Basic ' + Buffer.from(QILI_USER + ':' + QILI_DEVICE).toString('base64');
  const base = '/dav/calendars/' + encodeURIComponent(QILI_USER) + '/personal/';
  const uid = 'qili-live-' + randomUUID();
  const path = base + uid + '.ics';
  const ics = version => [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Qili//DAV integration test//EN',
    'BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:20260201T010000Z', 'DTSTART:20260202T010000Z',
    'DTEND:20260202T013000Z', 'SUMMARY:临时同步测试 ' + version, 'SEQUENCE:' + version,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');

  // Only send credentials to the operator-configured origin, never to a redirect or a returned href.
  async function request(label, method, target, expected, body, headers = {}) {
    step = label;
    lastStatus = undefined;
    const response = await fetch(url.origin + target, {
      method, redirect: 'error', signal: AbortSignal.timeout(20_000), body,
      headers: { Authorization: authorization, ...headers },
    });
    lastStatus = response.status;
    check(response.status === expected);
    return { body: await response.text(), etag: response.headers.get('ETag') };
  }
  const put = (label, version, status, condition) =>
    request(label, 'PUT', path, status, ics(version), { 'Content-Type': 'text/calendar; charset=utf-8', ...condition });
  const prop = await request('读取个人日历同步令牌', 'PROPFIND', base, 207,
    '<propfind xmlns="DAV:"><prop><sync-token/></prop></propfind>',
    { Depth: '0', 'Content-Type': 'application/xml' });
  let token = parse(prop.body).rows.find(row => row.href === base)?.['sync-token']?.trim();
  const validToken = t => /^urn:qili:sync:personal:\d+$/.test(t);
  check(validToken(token));

  async function sync(label, etag) {
    const res = await request(label, 'REPORT', base, 207,
      `<sync-collection xmlns="DAV:"><sync-token>${token}</sync-token><sync-level>1</sync-level>
        <prop><getetag/></prop></sync-collection>`, { Depth: '0', 'Content-Type': 'application/xml' });
    const delta = parse(res.body);
    const row = delta.rows.find(row => row.href === path);
    check(validToken(delta.token) && delta.token !== token);
    check(etag ? row?.getetag === etag && row.status.includes(' 200 ') : row?.status.includes(' 404 '));
    token = delta.token;
  }

  let created = false;
  try {
    const first = await put('首次创建', 0, 201, { 'If-None-Match': '*' });
    created = true;
    check(first.etag && !first.etag.startsWith('W/'));
    const original = await request('读取创建结果', 'GET', path, 200);
    check(original.etag === first.etag && original.body === ics(0));
    await put('拒绝重复创建', 1, 412, { 'If-None-Match': '*' });
    await sync('核对创建增量', first.etag);
    const second = await put('按最新版本更新', 1, 204, { 'If-Match': first.etag });
    check(second.etag && second.etag !== first.etag);
    await put('拒绝过期版本覆盖', 0, 412, { 'If-Match': first.etag });
    const current = await request('确认冲突后内容未回退', 'GET', path, 200);
    check(current.etag === second.etag && current.body === ics(1));
    await sync('核对更新增量', second.etag);
    await request('删除本次测试日程', 'DELETE', path, 204, undefined, { 'If-Match': current.etag });
    created = false;
    await request('确认已删除', 'GET', path, 404);
    await sync('核对增量删除', null);
  } finally {
    if (created) {
      const originalStep = step, originalStatus = lastStatus;
      try {
        const item = await request('清理前核对日程', 'GET', path, 200);
        check(item.etag && (item.body === ics(0) || item.body === ics(1)));
        await request('条件清理', 'DELETE', path, 204, undefined, { 'If-Match': item.etag });
      } catch {
        console.error('无法确认测试日程已清理，需核对 UID', uid);
      }
      step = originalStep;
      lastStatus = originalStatus;
    }
  }
  console.log('通过 CalDAV 在线回归，已核实读写、冲突保护、增量同步和增量删除。');
}

if (!process.env.NODE_TEST_CONTEXT) {
  try {
    await run();
  } catch {
    // Network and parser errors may contain request URLs or private calendar content.
    console.error('CalDAV 回归失败于「' + step + '」', lastStatus ? 'HTTP ' + lastStatus : '');
    process.exitCode = 1;
  }
}
