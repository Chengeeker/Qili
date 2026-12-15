import { SaxesParser } from 'saxes';
import { overlaps } from './ical.js';
import { limitedText, MiB } from './common.js';

const namespaces = {
  D: 'DAV:',
  C: 'urn:ietf:params:xml:ns:caldav',
  A: 'http://apple.com/ns/ical/',
  CS: 'http://calendarserver.org/ns/',
};
const prefixes = new Map(Object.entries(namespaces).map(([p, uri]) => [uri, p]));
const declarations = Object.entries(namespaces).map(([p, uri]) => `xmlns:${p}="${uri}"`).join(' ');
const reports = ['C:calendar-query', 'C:calendar-multiget', 'D:sync-collection'];
const maxResource = MiB / 2;
const mediaType = 'text/calendar; charset=utf-8';
const encoder = new TextEncoder();
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
const href = path => `<D:href>${escape(path)}</D:href>`;
const child = (node, name) => node?.children.find(n => n.name === name);
const children = (node, name) => node.children.filter(n => n.name === name);
const text = node => node?.text.trim();
const syncToken = (cal, version = cal.version) => `urn:qili:sync:${encodeURIComponent(cal.id)}:${version}`;

function response(status, body = null, headers = {}) {
  return new Response(body, { status, headers: { DAV: '1, calendar-access', 'Cache-Control': 'private, no-store, no-transform', ...headers } });
}

function xml(name, content, status = 207) {
  return response(status, `<?xml version="1.0" encoding="utf-8"?><D:${name} ${declarations}>${content}</D:${name}>`,
    { 'Content-Type': 'application/xml; charset=utf-8' });
}

function fail(status, reason) {
  throw reason ? xml('error', `<${reason}/>`, status) : response(status);
}

// Resolve namespace URIs instead of assuming particular caller-selected prefixes.
function parseXml(body) {
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  let root, count = 0;
  parser.on('doctype', () => fail(400));
  parser.on('opentag', tag => {
    if (++count > 4096 || stack.length >= 20) fail(413);
    const prefix = prefixes.get(tag.uri);
    const node = {
      name: prefix ? `${prefix}:${tag.local}` : null, local: tag.local, uri: tag.uri,
      attrs: tag.attributes, text: '', children: [],
    };
    if (stack.length) stack.at(-1).children.push(node);
    else root = node;
    stack.push(node);
  });
  const append = s => { if (stack.length) stack.at(-1).text += s; };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => stack.pop());
  parser.on('error', () => fail(400));
  parser.write(body).close();
  // Unknown property names are echoed once per resource in a multistatus.
  const props = child(root, 'D:prop') ?? child(root, 'D:include');
  if (props && (props.children.length > 128 ||
    props.children.reduce((size, n) => size + n.local.length + n.uri.length, 0) > 8192)) fail(413);
  return root;
}

function decodePart(part) {
  let value;
  try { value = decodeURIComponent(part); } catch { fail(400); }
  if (!value || value === '.' || value === '..' || /[\/\\\x00-\x1f\x7f]/.test(value)
    || encoder.encode(value).length > 255) fail(400);
  return value;
}

function paths(user) {
  const principal = '/dav/principals/' + encodeURIComponent(user) + '/';
  const home = '/dav/calendars/' + encodeURIComponent(user) + '/';
  return {
    user, principal, home,
    calendar: cal => home + encodeURIComponent(cal.id) + '/',
    item: (cal, key) => home + encodeURIComponent(cal.id) + '/' + encodeURIComponent(key),
  };
}

async function locate(path, p, store) {
  const parts = path.replace(/\/$/, '').split('/').slice(1).map(decodePart);
  if (!parts.length) return { path: '/', type: 'root' };
  if (parts[0] !== 'dav' || parts.length > 5) fail(404);
  if (parts.length === 1) return { path: '/dav/', type: 'root' };
  const group = parts[1];
  if (group !== 'principals' && group !== 'calendars') fail(404);
  if (parts.length === 2) return { path: `/dav/${group}/`, type: group };
  if (parts[2].normalize('NFC') !== p.user) fail(404);
  if (group === 'principals') {
    if (parts.length !== 3) fail(404);
    return { path: p.principal, type: 'principal' };
  }
  if (parts.length === 3) return { path: p.home, type: 'home' };
  const cal = (await store.calendars()).find(c => c.id === parts[3]);
  if (!cal) fail(404);
  if (parts.length === 4) return { path: p.calendar(cal), type: 'calendar', cal };
  if (path.endsWith('/')) fail(404);
  return { path: p.item(cal, parts[4]), type: 'item', cal, key: parts[4] };
}

function properties(resource, p) {
  const { type, cal, item } = resource;
  const privileges = ['read', 'read-current-user-privilege-set'];
  if (cal && !cal.readonly) {
    privileges.push('write', 'write-content');
    if (!item) privileges.push('bind', 'unbind');
  }
  const props = {
    'D:current-user-principal': href(p.principal),
    'D:principal-collection-set': href('/dav/principals/'),
    'D:owner': href(p.principal),
    'D:current-user-privilege-set': privileges.map(n => `<D:privilege><D:${n}/></D:privilege>`).join(''),
    'D:displayname': escape(item?.href ?? cal?.name ?? (type === 'principal' ? p.user : 'Qili')),
    'D:resourcetype': item ? '' : '<D:collection/>',
  };
  if (type === 'principal' || type === 'root') {
    props['C:calendar-home-set'] = href(p.home);
    props['D:principal-URL'] = href(p.principal);
  }
  if (type === 'principal') {
    props['D:resourcetype'] = '<D:principal/>';
    props['C:calendar-user-address-set'] = href(p.principal);
    props['C:calendar-user-type'] = 'INDIVIDUAL';
  }
  if (type === 'calendar') Object.assign(props, {
    'D:resourcetype': '<D:collection/><C:calendar/>',
    'D:supported-report-set': reports.map(n =>
      `<D:supported-report><D:report><${n}/></D:report></D:supported-report>`).join(''),
    'D:sync-token': syncToken(cal),
    'CS:getctag': cal.version,
    'A:calendar-color': escape(cal.color + 'FF'),
    'C:supported-calendar-component-set': '<C:comp name="VEVENT"/>',
    'C:supported-calendar-data': '<C:calendar-data content-type="text/calendar" version="2.0"/>',
    'C:max-resource-size': maxResource,
  });
  if (item) Object.assign(props, {
    'D:getetag': escape(item.etag),
    'D:getcontenttype': mediaType,
    'D:getcontentlength': () => encoder.encode(item.ics).length,
    'D:getlastmodified': new Date(item.modified).toUTCString(),
  });
  return props;
}

function propstat(values, status) {
  return values ? `<D:propstat><D:prop>${values}</D:prop><D:status>HTTP/1.1 ${status}</D:status></D:propstat>` : '';
}

function render(resource, p, query) {
  const props = properties(resource, p);
  const namesOnly = child(query, 'D:propname');
  let requested = child(query, 'D:prop')?.children;
  if (!requested || namesOnly) {
    requested = Object.keys(props).filter(name => namesOnly || name !== 'D:sync-token').map(name => ({ name }));
    requested.push(...(child(query, 'D:include')?.children ?? []));
  }
  if (resource.item && query?.name !== 'D:propfind') {
    props['C:calendar-data'] = () => escape(resource.item.ics);
  }
  let found = '', missing = '';
  const seen = new Set();
  for (const { name, uri, local } of requested) {
    const tag = name ?? `${local} xmlns="${escape(uri).replaceAll('"', '&quot;')}"`;
    if (seen.has(tag)) continue;
    seen.add(tag);
    if (!Object.hasOwn(props, name)) missing += `<${tag}/>`;
    else if (namesOnly) found += `<${name}/>`;
    else {
      const value = typeof props[name] === 'function' ? props[name]() : props[name];
      found += `<${name}>${value}</${name}>`;
    }
  }
  return `<D:response>${href(resource.path)}${propstat(found, '200 OK')}${propstat(missing, '404 Not Found')}</D:response>`;
}

function itemResource(p, cal, item) {
  return { path: p.item(cal, item.href), type: 'item', cal, item };
}

async function members(resource, p, store) {
  switch (resource.type) {
    case 'root': return [{ path: '/dav/principals/', type: 'principals' }, { path: '/dav/calendars/', type: 'calendars' }];
    case 'principals': return [{ path: p.principal, type: 'principal' }];
    case 'calendars': return [{ path: p.home, type: 'home' }];
    case 'home': return (await store.calendars()).map(cal => ({ path: p.calendar(cal), type: 'calendar', cal }));
    case 'calendar': return (await store.list(resource.cal.id)).map(item => itemResource(p, resource.cal, item));
    default: return [];
  }
}

async function propfind(request, target, p, store, query) {
  if (query && query.name !== 'D:propfind') fail(400);
  const depth = request.headers.get('Depth') ?? '0';
  if (depth.toLowerCase() === 'infinity') fail(403, 'D:propfind-finite-depth');
  if (depth !== '0' && depth !== '1') fail(400);
  if (target.type === 'item') {
    target.item = await store.get(target.cal.id, target.key);
    if (!target.item) fail(404);
  }
  const resources = [target];
  if (depth === '1') resources.push(...await members(target, p, store));
  return xml('multistatus', resources.map(r => render(r, p, query)).join(''));
}

function dateTime(value) {
  if (!/^\d{8}T\d{6}Z$/.test(value)) fail(403, 'C:valid-filter');
  const iso = value.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6.000Z');
  const date = new Date(iso);
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== iso) fail(403, 'C:valid-filter');
  return date.valueOf();
}

function eventFilter(query) {
  const filter = child(query, 'C:filter');
  if (!filter) return () => true;
  const calendar = child(filter, 'C:comp-filter');
  if (calendar?.attrs.name?.value !== 'VCALENDAR' || filter.children.length !== 1) fail(403, 'C:valid-filter');
  if (!calendar.children.length) return () => true;
  const event = child(calendar, 'C:comp-filter');
  if (!event || calendar.children.length !== 1) fail(403, 'C:supported-filter');
  const component = event.attrs.name?.value;
  if (['VTODO', 'VJOURNAL', 'VFREEBUSY'].includes(component)) return () => false;
  if (component !== 'VEVENT') fail(403, 'C:supported-filter');
  if (children(event, 'C:time-range').length > 1) fail(403, 'C:valid-filter');
  const tests = event.children.map(n => {
    if (n.name === 'C:time-range') {
      const start = n.attrs.start ? dateTime(n.attrs.start.value) : -Infinity;
      const end = n.attrs.end ? dateTime(n.attrs.end.value) : Infinity;
      if (start >= end || (!n.attrs.start && !n.attrs.end)) fail(403, 'C:valid-filter');
      return item => {
        // Reuse one-off UTC previews without parsing the whole collection.
        // Date-only values and recurring groups require calendar semantics.
        if (item.starts?.endsWith('Z') && item.ends?.endsWith('Z')) {
          const from = Date.parse(item.starts), to = Date.parse(item.ends);
          return from < end && (to === from ? from >= start : to > start);
        }
        return overlaps(item.ics, start, end);
      };
    }
    if (n.name === 'C:prop-filter' && n.attrs.name?.value === 'UID') {
      const match = child(n, 'C:text-match');
      if (!n.children.length) return () => true;
      if (!match || n.children.length > 1) fail(403, 'C:supported-filter');
      const collation = match.attrs.collation?.value ?? 'i;ascii-casemap';
      if (!['i;ascii-casemap', 'i;octet'].includes(collation)) fail(403, 'C:supported-collation');
      const normalize = s => collation === 'i;octet' ? s : s.replace(/[A-Z]/g, c => c.toLowerCase());
      const needle = normalize(match.text);
      return item => normalize(item.uid).includes(needle) !== (match.attrs['negate-condition']?.value === 'yes');
    }
    fail(403, 'C:supported-filter');
  });
  return item => tests.every(fn => fn(item));
}

function statusRow(path, status) {
  return `<D:response>${href(path)}<D:status>HTTP/1.1 ${status}</D:status></D:response>`;
}

function multiget(query, url, p, cal, items) {
  const map = new Map(items.map(item => [item.href, item]));
  const requested = new Set();
  const base = p.calendar(cal);
  for (const node of children(query, 'D:href')) {
    let u;
    try { u = new URL(text(node), new URL(base, url)); } catch { fail(400); }
    // Hrefs are keys into this single collection. Never fetch the supplied URLs.
    if (u.origin !== url.origin || u.search || u.hash || u.username || u.password
      || !u.pathname.startsWith(base)) fail(403);
    requested.add(decodePart(u.pathname.slice(base.length)));
  }
  if (!requested.size) fail(400);
  return Array.from(requested, key => map.has(key)
    ? render(itemResource(p, cal, map.get(key)), p, query)
    : statusRow(p.item(cal, key), '404 Not Found')).join('');
}

async function sync(query, p, cal, store) {
  const token = text(child(query, 'D:sync-token'));
  const level = text(child(query, 'D:sync-level'));
  if (token === undefined || !['1', 'infinite'].includes(level)) fail(400);
  const since = token ? Number(token.split(':').at(-1)) : 0;
  if (token && (!Number.isSafeInteger(since) || since < 0 || since > cal.version || token !== syncToken(cal, since))) {
    fail(403, 'D:valid-sync-token');
  }
  // The token never advances beyond the version observed before listing changes.
  const rows = token ? await store.changes(cal.id, since, cal.version) : await store.list(cal.id);
  const limit = child(query, 'D:limit');
  if (limit) {
    const n = Number(text(child(limit, 'D:nresults')));
    if (!Number.isSafeInteger(n) || n < 1) fail(400);
    if (rows.length > n) fail(507, 'D:number-of-matches-within-limits');
  }
  return rows.map(item => item.deleted
    ? statusRow(p.item(cal, item.href), '404 Not Found')
    : render(itemResource(p, cal, item), p, query)).join('')
    + `<D:sync-token>${syncToken(cal)}</D:sync-token>`;
}

async function report(url, target, p, store, query) {
  if (!query) fail(400);
  if (target.type !== 'calendar' || !reports.includes(query.name)) fail(403, 'D:supported-report');
  const data = child(child(query, 'D:prop'), 'C:calendar-data');
  if (data && (data.attrs['content-type']?.value && data.attrs['content-type'].value !== 'text/calendar'
    || data.attrs.version?.value && data.attrs.version.value !== '2.0')) fail(403, 'C:supported-calendar-data');
  if (data?.children.length) fail(403, 'C:supported-calendar-data');
  const { cal } = target;
  if (query.name === 'D:sync-collection') return xml('multistatus', await sync(query, p, cal, store));
  const items = await store.list(cal.id, query.name === 'C:calendar-query');
  if (query.name === 'C:calendar-multiget') return xml('multistatus', multiget(query, url, p, cal, items));
  const matches = items.filter(eventFilter(query));
  return xml('multistatus', matches.map(item => render(itemResource(p, cal, item), p, query)).join(''));
}

async function readItem(request, { cal, key }, store, { ifMatch, ifNoneMatch }) {
  const item = await store.get(cal.id, key);
  if (!item) fail(404);
  const headers = { ETag: item.etag, 'Last-Modified': new Date(item.modified).toUTCString() };
  if (ifMatch && ifMatch !== '*' && !ifMatch.split(',').some(v => v.trim() === item.etag)) fail(412);
  if (ifNoneMatch === '*' || ifNoneMatch?.split(',').some(v => v.trim().replace(/^W\//, '') === item.etag)) {
    return response(304, null, headers);
  }
  return response(200, request.method === 'HEAD' ? null : item.ics, {
    ...headers, 'Content-Type': mediaType, 'Content-Length': String(encoder.encode(item.ics).length),
    'X-Content-Type-Options': 'nosniff',
  });
}

async function handleItem(request, target, p, store) {
  const { method, headers } = request;
  const { cal, key } = target;
  const conditions = { ifMatch: headers.get('If-Match'), ifNoneMatch: headers.get('If-None-Match') };
  if (method === 'GET' || method === 'HEAD') return readItem(request, target, store, conditions);
  if (method !== 'PUT' && method !== 'DELETE') fail(405);
  if (cal.readonly) fail(403);
  if (headers.has('If')) fail(412); // Unsupported DAV state-list conditions must never be bypassed.
  if (method === 'DELETE') {
    await store.remove(cal.id, key, conditions);
    return response(204);
  }
  const ics = await limitedText(request, maxResource, true);
  try {
    const { created, etag } = await store.put(cal.id, key, ics, conditions);
    return response(created ? 201 : 204, null, { ETag: etag });
  } catch (err) {
    if (err.conflictHref) {
      return xml('error', `<C:no-uid-conflict>${href(p.item(cal, err.conflictHref))}</C:no-uid-conflict>`, 403);
    }
    if (err.status === 400) fail(403, 'C:valid-calendar-data');
    throw err;
  }
}

// Authentication and OPTIONS handling live in the Worker entry point.
export async function dav(request, username, store) {
  try {
    const url = new URL(request.url);
    if (/^\/\.well-known\/caldav\/?$/.test(url.pathname)) {
      return response(307, null, { Location: new URL('/dav/', url).href });
    }
    const p = paths(username);
    const target = await locate(url.pathname, p, store);
    if (request.method === 'PROPFIND' || request.method === 'REPORT') {
      const body = (await limitedText(request, MiB / 4)).trim();
      const query = body ? parseXml(body) : null;
      if (request.method === 'PROPFIND') return await propfind(request, target, p, store, query);
      return await report(url, target, p, store, query);
    }
    if (target.type !== 'item') fail(405);
    return await handleItem(request, target, p, store);
  } catch (err) {
    if (err instanceof Response) return err;
    if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) return response(err.status);
    throw err;
  }
}
