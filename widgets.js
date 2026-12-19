import { randomBytes } from 'node:crypto';
import { expandEntries } from './public/recurrence.js';
import { trolleyExpiry } from './public/shopping.js';

const base = '/api/v1/widgets';
const keyPattern = /^[a-f0-9]{64}$/;
const limit = 30 * 86400000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function widgetRoutes({ db, demo, digest, sessionToken, lookupSession, ownerKey, owner, entries, members,
  household, today, timezone, validDate, addDays, selectEntry, putEntry, seriesMutation, read, send }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS widget_pairings (
      challenge TEXT PRIMARY KEY, session_digest TEXT NOT NULL REFERENCES sessions(token_digest) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS widget_devices (
      id TEXT PRIMARY KEY, token_digest TEXT UNIQUE NOT NULL,
      session_digest TEXT NOT NULL REFERENCES sessions(token_digest) ON DELETE CASCADE,
      member_id TEXT, owner_key TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL
    );
  `);
  const response = (res, result, status = 200) => send(res, result, status, undefined, { 'Cache-Control': 'no-store' });
  const attempts = [];
  const subject = user => user.memberId ?? null;
  const pairing = db.prepare('SELECT * FROM widget_pairings WHERE challenge = ? AND expires > ?');
  const removePairing = db.prepare('DELETE FROM widget_pairings WHERE challenge = ?');
  const byToken = db.prepare('SELECT * FROM widget_devices WHERE token_digest = ? AND expires > ?');
  const deviceList = db.prepare('SELECT id, created, expires FROM widget_devices WHERE member_id IS ? AND owner_key IS ? AND expires > ? ORDER BY created DESC');
  const removeDevice = db.prepare('DELETE FROM widget_devices WHERE id = ? AND member_id IS ? AND owner_key IS ?');
  const ownerScope = user => user.role === 'owner' ? ownerKey : null;
  const username = session => session.member_id ? session.username : owner.username;

  function project(item, people) {
    const person = item.people.map(id => people.find(member => member.id === id)).filter(Boolean);
    return {
      id: item.id, seriesId: item.seriesId, originalDate: item.originalDate, birthdayId: item.birthdayId,
      title: item.title, kind: item.kind, date: item.date, endDate: item.endDate, time: item.time,
      color: person[0]?.color || '#6242bc', assignees: person.map(member => member.name),
      checked: item.completed === true, version: item.updatedAt
    };
  }

  function prices(query) {
    const end = today();
    const weekday = new Date(end + 'T12:00:00Z').getUTCDay();
    const weekStart = addDays(end, -((weekday + 6) % 7));
    const previousStart = addDays(weekStart, -7);
    const store = query.get('store');
    const from = addDays(end, -30);
    const parameters = new URLSearchParams({ from, to: end, basis: 'regular' });
    if (store) parameters.set('store', store);
    const report = household.getReport(parameters);
    if (store && !report.stores.some(item => item.id === store)) fail(404, 'Store not found.');
    const spend = (start, finish) => {
      const totals = report.receipts.filter(item => item.total != null && item.purchased_on >= start && item.purchased_on <= finish);
      return { start, finish, receipts: totals.length, total: totals.length ? totals.reduce((sum, item) => sum + item.total, 0) : null };
    };
    const product = new Map(report.products.map(item => [item.id, item]));
    const changes = report.changes.filter(item => item.previous && item.difference !== 0 && item.latest.purchased_on >= from)
      .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference)).slice(0, 6).map(item => {
        const latest = item.latest;
        return { id: latest.product_id, storeId: latest.store_id, name: product.get(latest.product_id)?.name, pack: latest.amount ? latest.amount + ' ' + latest.unit : null,
          store: report.stores.find(value => value.id === latest.store_id)?.name,
          previous: item.previous.price, latest: latest.price, difference: item.difference, percentage: item.percentage,
          previousOn: item.previous.purchased_on, latestOn: latest.purchased_on };
      });
    const basket = report.comparisons.filter(item => item.matched > 0 && (!store || item.id === store)).slice(0, 5)
      .map(item => ({ store: item.store, matched: item.matched, count: report.basket.length,
        difference: item.latest - item.previous, percentage: item.previous ? (item.latest - item.previous) / item.previous * 100 : null }));
    return { current: spend(weekStart, end), previous: spend(previousStart, addDays(end, -7)),
      from, to: end, changes, basket, stores: report.stores.map(({ id, name }) => ({ id, name })) };
  }

  return async (url, request, res, webUser) => {
    if (demo) fail(403, 'Connect widgets to a private Family Huddle installation.');
    const path = url.pathname.slice(base.length);
    const method = request.method;
    const now = Date.now();
    if (path === '/pair/exchange' && method === 'POST') {
      while (attempts.length && attempts[0] <= now - 60000) attempts.shift();
      if (attempts.length >= 90) fail(429, 'Try connecting again in a minute.');
      attempts.push(now);
      const { verifier } = await read(request);
      if (typeof verifier !== 'string' || !keyPattern.test(verifier)) fail(400, 'Invalid device request.');
      const challenge = digest(verifier);
      const approved = pairing.get(challenge, Date.now());
      const session = approved && lookupSession.get(approved.session_digest, Date.now());
      if (!session || !session.member_id && session.owner_key !== ownerKey) fail(404, 'Approve the request in Family Huddle first.');
      const token = randomBytes(32).toString('hex');
      const id = randomBytes(16).toString('hex');
      const expires = Math.min(now + limit, session.expires_at);
      db.exec('BEGIN IMMEDIATE');
      try {
        removePairing.run(challenge);
        db.prepare('DELETE FROM widget_devices WHERE expires <= ?').run(now);
        db.prepare('INSERT INTO widget_devices VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, digest(token), approved.session_digest,
          session.member_id, session.owner_key, now, expires);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return response(res, { token, expires, username: username(session) });
    }
    if (path === '/pair/approve' || path === '/devices' || /^\/devices\/[a-f0-9]{32}$/.test(path)) {
      if (!webUser) fail(401, 'Sign in to Family Huddle.');
      const session = digest(sessionToken(request));
      if (path === '/pair/approve' && method === 'POST') {
        const { challenge } = await read(request);
        if (!currentSession(session)) fail(401, 'Sign in again to approve this device.');
        if (typeof challenge !== 'string' || !keyPattern.test(challenge)) fail(400, 'Invalid device request.');
        db.prepare('DELETE FROM widget_pairings WHERE expires <= ?').run(now);
        db.prepare('DELETE FROM widget_pairings WHERE session_digest = ?').run(session);
        db.prepare('INSERT OR IGNORE INTO widget_pairings VALUES (?, ?, ?)').run(challenge, session, now + 300000);
        if (pairing.get(challenge, now)?.session_digest !== session) fail(409, 'Generate a new connection request.');
        return response(res, {});
      }
      if (path === '/devices' && method === 'GET') return response(res, deviceList.all(subject(webUser), ownerScope(webUser), now));
      if (method === 'DELETE' && path.startsWith('/devices/')) {
        removeDevice.run(path.split('/').at(-1), subject(webUser), ownerScope(webUser));
        return response(res, {});
      }
      fail(404, 'Page not found.');
    }
    const token = request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const device = token && byToken.get(digest(token), now);
    const session = device && currentSession(device.session_digest);
    if (!session) fail(401, 'Reconnect Family Huddle in Widgets & Settings.');
    if (path === '/disconnect' && method === 'DELETE') {
      db.prepare('DELETE FROM widget_devices WHERE id = ?').run(device.id);
      return response(res, {});
    }
    const query = url.searchParams;
    const people = members();
    const member = query.get('member');
    if (member && !people.some(person => person.id === member)) fail(404, 'Family member not found.');
    const includes = item => !member || item.people.includes(member) || item.people.includes('family');
    const common = { timezone, today: today(), expires: device.expires };
    if (method === 'GET' && path === '/profile') {
      return response(res, { ...common, members: people, username: username(session), memberId: session.member_id, ...household.widgetOptions() });
    }
    if (method === 'GET' && (path === '/calendar' || path === '/tasks')) {
      const calendar = path === '/calendar';
      const from = calendar ? query.get('from') : addDays(today(), -90);
      const to = calendar ? query.get('to') : addDays(today(), 14);
      if (!validDate(from) || !validDate(to) || to < from || to > addDays(from, calendar ? 41 : 104)) fail(400, 'Choose a valid date range.');
      const all = calendar ? entries() : entries().filter(item => item.kind === 'reminder');
      const results = expandEntries(all, from, to).filter(item => includes(item) && (calendar || item.kind === 'reminder'));
      if (calendar) results.push(...household.birthdayEntries(from, to));
      if (!calendar) {
        // Keep old one-off overdue tasks visible, while bounding recurring overdue expansion.
        results.push(...all.filter(item => !item.repeat && !item.completed && item.date < from && includes(item)));
        const day = today();
        const order = item => (item.completed === true ? 3 : 0) + (item.date === day ? 0 : item.date < day ? 1 : 2);
        results.sort((a, b) => order(a) - order(b) || (a.date < day ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)));
      }
      return response(res, { ...common, entries: results.slice(0, calendar ? 600 : 80).map(item => project(item, people)),
        truncated: results.length > (calendar ? 600 : 80) });
    }
    if (method === 'GET' && path === '/shopping') {
      const list = household.widgetShopping(query.get('list'));
      if (!list) return response(res, { ...common, list: null });
      const store = query.get('store');
      const rows = store ? list.rows.filter(row => row.offers.some(offer => offer.store === store)) : list.rows;
      const remaining = rows.filter(row => !row.checked);
      const done = rows.filter(row => row.checked && trolleyExpiry(row) > now);
      const projectRow = ({ id, name, quantity, checked, version, offers }) => ({ id, name, quantity, checked, version, store: store || offers[0]?.store });
      return response(res, { ...common, list: { id: list.id, name: list.name }, remaining: remaining.length,
        rows: remaining.slice(0, 30).concat(query.get('done') === '1' ? done.slice(0, 12) : []).map(projectRow) });
    }
    if (method === 'GET' && path === '/prices') return response(res, { ...common, ...prices(query) });
    const shop = path.match(/^\/shopping\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/);
    const task = path.match(/^\/tasks\/([a-f0-9-]{36})$/);
    if (method === 'PATCH' && (shop || task)) {
      const body = await read(request);
      if (typeof body.checked !== 'boolean' || typeof body.previous !== 'boolean') fail(400, 'Choose a checklist status.');
      if (!currentSession(device.session_digest) || !byToken.get(digest(token), Date.now())) fail(401, 'Reconnect Family Huddle in Widgets & Settings.');
      if (shop) {
        if (!household.widgetOptions().lists.some(list => list.id === shop[1])) fail(404, 'Shopping list not found.');
        return household.handle('/api/household/lists/' + shop[1] + '/rows/' + shop[2], 'PATCH', request, res,
          async () => body, (r, value) => response(r, { checked: value.checked }), { role: 'widget' }, query);
      }
      const record = selectEntry.get(task[1]);
      const row = record && JSON.parse(record.payload);
      if (!row) fail(404, 'Reminder not found.');
      const occurrence = body.occurrence;
      if (row.repeat && !validDate(occurrence) || !row.repeat && occurrence) fail(400, 'Choose a reminder occurrence.');
      const override = row.exceptions?.[occurrence];
      const visible = override === null ? null : override || row;
      if (!visible || visible.kind !== 'reminder') fail(404, 'Reminder not found.');
      if (row.repeat && !expandEntries([row], override?.date || occurrence, override?.date || occurrence).some(item => item.originalDate === occurrence)) {
        fail(404, 'Reminder occurrence not found.');
      }
      if (Boolean(visible.completed) === body.checked) return response(res, { checked: body.checked });
      if (row.updatedAt !== body.version || Boolean(visible.completed) !== body.previous) fail(409, 'This reminder changed. Refresh the widget.');
      if (row.repeat) {
        seriesMutation(row, occurrence, { ...visible, date: override?.date || occurrence, completed: body.checked, scope: 'one' }, false);
      } else {
        putEntry.run(row.id, JSON.stringify({ ...row, completed: body.checked, updatedAt: new Date().toISOString() }));
      }
      return response(res, { checked: body.checked });
    }
    fail(404, 'Page not found.');
  };

  function currentSession(key) {
    const session = lookupSession.get(key, Date.now());
    return session && (session.member_id || session.owner_key === ownerKey) ? session : null;
  }
}
