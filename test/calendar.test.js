import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { acceptedStep, totp } from '../two-factor.js';

async function startPrivateServer(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'huddle-test-'));
  const child = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, HUDDLE_PASSWORD: 'integration-test-password', HUDDLE_DATA_DIR: directory, HUDDLE_TIMEZONE: 'Europe/London', PORT: '0', HOST: '127.0.0.1', ...options },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  const port = await Promise.race([
    new Promise(resolve => child.stdout.on('data', data => {
      const match = String(data).match(/listening on port (\d+)/);
      if (match) resolve(match[1]);
    })),
    exited.then(([code]) => { throw new Error('Server exited with ' + code); })
  ]);
  return 'http://127.0.0.1:' + port;
}

test('calendar exports inclusive holidays and protects private feed and API access', { timeout: 15000 }, async t => {
  const url = await startPrivateServer(t);
  assert.equal((await fetch(url + '/api/calendar')).status, 401);
  const signIn = await fetch(url + '/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'integration-test-password' })
  });
  assert.equal(signIn.status, 200);
  assert.match(signIn.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Secure/);
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const app = (path, method = 'GET', body) => fetch(url + path, {
    method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const first = await (await app('/api/members', 'POST', { name: 'Sam', color: '#a25477' })).json();
  const second = await (await app('/api/members', 'POST', { name: 'Alex', color: '#2b8279' })).json();
  const holiday = await (await app('/api/entries', 'POST', {
    kind: 'holiday', title: 'School break, week 1', date: '2027-07-28', endDate: '2027-08-10', people: [first.id]
  })).json();
  await app('/api/entries', 'POST', {
    kind: 'event', title: 'Family dinner', date: '2027-08-01', time: '16:30', endTime: '17:30', people: ['family']
  });
  await app('/api/entries', 'POST', {
    kind: 'reminder', title: 'Private reminder', date: '2027-08-02', people: [second.id]
  });

  const exportResponse = await app('/calendar.ics');
  assert.match(exportResponse.headers.get('content-disposition'), /attachment/);
  const exported = await exportResponse.text();
  assert.match(exported, /SUMMARY:School break\\, week 1\r\nDTSTART;VALUE=DATE:20270728\r\nDTEND;VALUE=DATE:20270811\r\nTRANSP:TRANSPARENT/);
  assert.match(exported, /DTSTART:20270801T153000Z/);
  assert.match(exported, /Private reminder/);

  const feed = await (await app('/api/access', 'POST', { label: 'Test feed', type: 'feed', member: first.id })).json();
  const feedURL = url + '/feed/' + feed.token + '.ics';
  const subscription = await fetch(feedURL);
  assert.match(subscription.headers.get('content-type'), /text\/calendar/);
  const subscribed = await subscription.text();
  assert.match(subscribed, /School break/);
  assert.match(subscribed, /Family dinner/);
  assert.doesNotMatch(subscribed, /Private reminder/);
  assert.equal((await fetch(url + '/api/v1/calendar', { headers: { Authorization: 'Bearer ' + feed.token } })).status, 401);

  const key = await (await app('/api/access', 'POST', { label: 'Test API', type: 'api', member: first.id })).json();
  const assistant = path => fetch(url + path, { headers: { Authorization: 'Bearer ' + key.token } });
  const assistantData = await (await assistant('/api/v1/calendar?from=2027-08-09&to=2027-08-10')).json();
  assert.deepEqual(assistantData.entries.map(item => item.id), [holiday.id]);
  assert.equal(assistantData.entries[0].endDate, '2027-08-10');
  assert.equal((await assistant('/api/v1/calendar?from=2027-02-29')).status, 400);
  assert.equal((await assistant('/api/calendar')).status, 401);

  assert.equal((await app('/api/entries/' + holiday.id, 'PUT', {
    ...holiday, date: '2027-08-03', endDate: '2027-08-16'
  })).status, 200);
  assert.equal((await app('/api/entries/' + holiday.id, 'PUT', holiday)).status, 409);
  assert.match(await (await fetch(feedURL)).text(), /DTEND;VALUE=DATE:20270817/);
  await app('/api/access/' + feed.id, 'DELETE');
  assert.equal((await fetch(feedURL)).status, 404);
});

test('TOTP matches the RFC test secret and rejects a reused time step', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(secret, 1), '287082');
  assert.equal(acceptedStep(secret, '287082', -1, 59000), 1);
  assert.equal(acceptedStep(secret, '287082', 1, 59000), null);
});

test('individual logins enforce owner permissions and two-factor recovery', { timeout: 15000 }, async t => {
  const base = await startPrivateServer(t);
  const request = (path, method = 'GET', body, cookie) => fetch(base + path, {
    method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const cookie = response => response.headers.get('set-cookie')?.split(';')[0];
  const owner = cookie(await request('/session', 'POST', { username: 'owner', password: 'integration-test-password' }));
  assert.ok(owner);
  const profile = await (await request('/api/members', 'POST', { name: 'Sam', color: '#a25477' }, owner)).json();
  const endpoint = '/api/members/' + profile.id + '/login';
  const credentials = { username: 'sam', password: 'a-family-member-passphrase' };
  assert.equal((await request(endpoint, 'PUT', { ...credentials, username: 'owner' }, owner)).status, 409);
  assert.equal((await request(endpoint, 'PUT', credentials, owner)).status, 200);
  const sam = cookie(await request('/session', 'POST', credentials));
  assert.ok(sam);
  assert.deepEqual((await (await request('/session', 'GET', null, sam)).json()).user, { username: 'sam', role: 'member', memberId: profile.id });
  assert.equal((await request('/api/access', 'GET', null, sam)).status, 403);
  assert.equal((await request(endpoint, 'PUT', credentials, sam)).status, 403);
  assert.equal((await request('/api/entries', 'POST', { kind: 'reminder', title: 'School work', date: '2027-07-01', people: [profile.id] }, sam)).status, 201);

  const secondSession = cookie(await request('/session', 'POST', credentials));
  const setup = await (await request('/session/two-factor/setup', 'POST', { password: credentials.password }, sam)).json();
  assert.match(setup.secret, /^[A-Z2-7]{32}$/);
  assert.equal((await request('/session/two-factor/enable', 'POST', { code: 'abcdef' }, sam)).status, 401);
  const code = totp(setup.secret, Math.floor(Date.now() / 30_000));
  const enabled = await (await request('/session/two-factor/enable', 'POST', { code }, sam)).json();
  assert.equal(enabled.recoveryCodes.length, 8);
  assert.equal((await request('/api/calendar', 'GET', null, secondSession)).status, 401);

  const challenged = await request('/session', 'POST', credentials);
  assert.deepEqual(await challenged.json(), { requiresTwoFactor: true });
  assert.equal(cookie(challenged), undefined);
  assert.equal((await request('/session', 'POST', { ...credentials, code })).status, 401);
  const freshCode = totp(setup.secret, Math.floor(Date.now() / 30_000) + 1);
  const totpSession = cookie(await request('/session', 'POST', { ...credentials, code: freshCode }));
  assert.ok(totpSession);
  const recovered = cookie(await request('/session', 'POST', { ...credentials, code: enabled.recoveryCodes[0] }));
  assert.ok(recovered);
  assert.equal((await request('/session', 'POST', { ...credentials, code: enabled.recoveryCodes[0] })).status, 401);
  assert.equal((await request('/session/two-factor', 'DELETE', { password: credentials.password, code: enabled.recoveryCodes[1] }, recovered)).status, 200);
  assert.equal((await request('/api/calendar', 'GET', null, sam)).status, 401);
  assert.equal((await request('/api/calendar', 'GET', null, totpSession)).status, 401);

  const reset = { ...credentials, password: 'a-different-member-passphrase' };
  assert.equal((await request(endpoint, 'PUT', reset, owner)).status, 200);
  assert.equal((await request('/api/calendar', 'GET', null, recovered)).status, 401);
  assert.equal((await request('/session', 'POST', credentials)).status, 401);
  const newSession = cookie(await request('/session', 'POST', reset));
  assert.ok(newSession);
  assert.equal((await request(endpoint, 'DELETE', null, owner)).status, 200);
  assert.equal((await request('/api/calendar', 'GET', null, newSession)).status, 401);
});

test('birthdays recur, receipt updates preserve store details, and card status is seasonal', { timeout: 15000 }, async t => {
  const base = await startPrivateServer(t);
  const credentials = await fetch(base + '/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'integration-test-password' })
  });
  const cookie = credentials.headers.get('set-cookie').split(';')[0];
  const app = (path, method = 'GET', body) => fetch(base + path, {
    method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const root = '/api/household';
  const birthday = await (await app(root + '/birthdays', 'POST', { name: 'Gran', month: 2, day: 29, year: 1960 })).json();
  assert.ok(birthday.id);
  assert.equal((await app(root + '/birthdays', 'POST', { name: 'Invalid', month: 2, day: 29, year: 1961 })).status, 400);
  const exportText = await (await app('/calendar.ics')).text();
  assert.match(exportText, /RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1/);
  const key = await (await app('/api/access', 'POST', { type: 'api', label: 'Assistant' })).json();
  const result = await (await fetch(base + '/api/v1/calendar?from=2027-01-01&to=2028-12-31', {
    headers: { Authorization: 'Bearer ' + key.token }
  })).json();
  assert.deepEqual(result.entries.map(item => [item.kind, item.date, item.age]), [
    ['birthday', '2027-02-28', 67], ['birthday', '2028-02-29', 68]
  ]);

  const shop = await (await app(root + '/lists', 'POST', { kind: 'shopping', name: 'Groceries' })).json();
  const shopURL = root + '/lists/' + shop.id;
  const item = await (await app(shopURL + '/rows', 'POST', { name: 'Oat milk', offers: [
    { store: 'Tesco', aisle: '4', url: 'https://example.com/oat-milk', price: 155 },
    { store: 'Asda', aisle: '2', price: 145 }
  ] })).json();
  const invalidURL = await app(shopURL + '/rows', 'POST', { name: 'Invalid', offers: [{ store: 'Asda', url: 'javascript:alert(1)' }] });
  assert.equal(invalidURL.status, 400);
  await app(shopURL + '/rows/' + item.id, 'PATCH', { checked: true });
  assert.equal((await app(shopURL + '/receipt', 'POST', { store: 'Tesco', prices: [{ id: item.id, price: 250 }, { id: 'missing', price: 110 }] })).status, 409);
  let snapshot = await (await app(root)).json();
  assert.equal(snapshot.lists[0].rows[0].offers[0].price, 155);
  assert.equal((await app(shopURL + '/receipt', 'POST', { store: 'Tesco', prices: [{ id: item.id, price: 170 }] })).status, 200);
  assert.equal((await app(shopURL + '/rows/' + item.id, 'PUT', item)).status, 409);
  snapshot = await (await app(root)).json();
  assert.deepEqual(snapshot.lists[0].rows[0].offers, [
    { store: 'Tesco', aisle: '4', url: 'https://example.com/oat-milk', price: 170 },
    { store: 'Asda', aisle: '2', url: '', price: 145 }
  ]);
  assert.equal(snapshot.lists[0].rows[0].checked, true);

  const group = await (await app(root + '/lists', 'POST', { kind: 'cards', name: 'School class' })).json();
  const groupURL = root + '/lists/' + group.id;
  assert.equal((await app(groupURL + '/rows', 'POST', { names: ['Robin', 'Jamie'] })).status, 200);
  snapshot = await (await app(root)).json();
  const robin = snapshot.lists.find(list => list.id === group.id).rows[0];
  await app(groupURL + '/rows/' + robin.id, 'PATCH', { year: 2027, sent: true });
  await app(groupURL + '/rows/' + robin.id, 'PATCH', { year: 2028, sent: false });
  snapshot = await (await app(root)).json();
  assert.deepEqual(snapshot.lists.find(list => list.id === group.id).rows[0].sent, [2027]);
  await app(groupURL, 'DELETE');
  snapshot = await (await app(root)).json();
  assert.equal(snapshot.lists.some(list => list.id === group.id), false);
});

test('series retain local time across DST, support scoped edits and export repeat rules', { timeout: 15000 }, async t => {
  const base = await startPrivateServer(t);
  const credentials = await fetch(base + '/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'integration-test-password' })
  });
  const cookie = credentials.headers.get('set-cookie').split(';')[0];
  const app = (path, method = 'GET', body) => fetch(base + path, {
    method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const saved = await (await app('/api/entries', 'POST', {
    kind: 'event', date: '2027-03-21', time: '10:00', endTime: '11:00',
    title: 'Sunday practice', people: ['family'], repeat: { frequency: 'weekly', count: 4 }
  })).json();
  assert.ok(saved.id);
  const series = '/api/series/' + saved.id + '/';
  const moved = await app(series + '2027-03-28', 'PUT', {
    ...saved, scope: 'one', date: '2027-03-29', title: 'Monday practice'
  });
  assert.equal(moved.status, 200);
  const current = (await (await app('/api/calendar')).json()).entries.find(item => item.id === saved.id);
  assert.equal((await app(series + '2027-04-04', 'DELETE', { scope: 'future', updatedAt: current.updatedAt })).status, 200);
  const token = (await (await app('/api/access', 'POST', { type: 'api', label: 'Calendar' })).json()).token;
  const calendar = async (from, to) => (await (await fetch(base + '/api/v1/calendar?from=' + from + '&to=' + to, {
    headers: { Authorization: 'Bearer ' + token }
  })).json()).entries;
  assert.deepEqual((await calendar('2027-03-20', '2027-04-20')).map(item => [item.date, item.time, item.title]), [
    ['2027-03-21', '10:00', 'Sunday practice'], ['2027-03-29', '10:00', 'Monday practice']
  ]);
  assert.equal((await app('/api/entries', 'POST', { kind: 'event', allDay: true, date: '2027-01-31', people: ['family'], title: 'Month end', repeat: { frequency: 'monthly', count: 3 } })).status, 201);
  assert.deepEqual((await calendar('2027-01-01', '2027-02-28')).map(item => item.date), ['2027-01-31', '2027-02-28']);
  const ics = await (await app('/calendar.ics')).text();
  assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:Europe\/London/);
  assert.match(ics, /DTSTART;TZID=Europe\/London:20270321T100000/);
  assert.match(ics, /EXDATE;TZID=Europe\/London:20270328T100000/);
  assert.match(ics, /DTSTART:20270329T090000Z/);
  assert.match(ics, /RRULE:FREQ=MONTHLY;BYMONTHDAY=31,-1;BYSETPOS=1;COUNT=3/);
});

test('store ageing, dated receipt corrections and regular basket reports preserve comparable prices', { timeout: 15000 }, async t => {
  const base = await startPrivateServer(t);
  const credentials = await fetch(base + '/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'integration-test-password' })
  });
  const cookie = credentials.headers.get('set-cookie').split(';')[0];
  const app = (path, method = 'GET', body) => fetch(base + '/api/household' + path, {
    method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const store = await (await app('/stores', 'POST', { name: 'Corner Shop' })).json();
  assert.ok(store.id);
  assert.equal((await app('/stores', 'POST', { name: 'corner shop' })).status, 409);
  const list = await (await app('/lists', 'POST', { kind: 'shopping', name: 'Weekly' })).json();
  const baseList = '/lists/' + list.id;
  const item = await (await app(baseList + '/rows', 'POST', { name: 'Butter', packSize: '250 g', packAmount: 250, packUnit: 'g',
    offers: [{ store: 'Corner Shop', aisle: '4', url: 'https://example.com/butter' }] })).json();
  const enter = (purchasedOn, price, type, extra = {}) => ({ store: 'Corner Shop', purchasedOn, total: price,
    prices: [{ id: item.id, description: 'BUTTER 250 G', price, type }], ...extra });
  assert.equal((await app(baseList + '/receipt', 'POST', enter('2021-12-30', 185, 'regular'))).status, 200);
  const second = await (await app(baseList + '/receipt', 'POST', enter('2022-01-02', 215, 'regular'))).json();
  assert.ok(second.receiptId);
  assert.equal((await app(baseList + '/receipt', 'POST', enter('2022-01-02', 215, 'regular'))).status, 409);
  assert.equal((await app(baseList + '/receipt', 'POST', enter('2022-01-03', 160, 'loyalty'))).status, 200);
  assert.equal((await app('/basket', 'PUT', { items: [{ id: item.productId, quantity: 2 }] })).status, 200);
  const report = async () => (await (await app('/reports?from=2021-12-31&to=2022-01-04&basis=regular&store=' + store.id)).json());
  const first = await report();
  assert.equal(first.changes[0].difference, 30);
  assert.equal(first.changes[0].percentage.toFixed(1), '16.2');
  assert.equal(first.changes[0].latest.price, 215);
  assert.equal(first.comparisons.find(item => item.id === store.id).latest, 430);
  assert.equal((await app(baseList + '/receipt/' + second.receiptId, 'PUT', enter('2022-01-02', 205, 'regular'))).status, 200);
  assert.equal((await report()).changes[0].difference, 20);
  assert.equal((await app('/stores/' + store.id, 'DELETE')).status, 409);
  assert.equal((await app('/stores/' + store.id, 'PUT', { name: 'Village Shop', archived: true })).status, 200);
  assert.equal((await report()).changes[0].latest.store, 'Village Shop');
  assert.equal((await (await app('')).json()).lists[0].rows[0].offers[0].aisle, '4');
  const group = await (await app('/lists', 'POST', { name: 'Invitations', kind: 'cards', annual: false })).json();
  const cards = '/lists/' + group.id;
  const recipient = await (await app(cards + '/rows', 'POST', { name: 'Friend', notes: 'Contact at school' })).json();
  assert.equal((await app(cards + '/rows/' + recipient.id, 'PATCH', { year: 0, sent: true })).status, 200);
  assert.equal((await app(cards + '/reset', 'POST', {})).status, 200);
  const after = (await (await app('')).json()).lists.find(list => list.id === group.id);
  assert.equal(after.annual, false);
  assert.equal(after.rows[0].notes, 'Contact at school');
  assert.deepEqual(after.rows[0].sent, []);
});

test('repeat frequencies honour short months, leap days and inclusive ending dates', async () => {
  const { expandEntries } = await import('../public/recurrence.js');
  const dates = (date, frequency, { count = null, until = '', pattern = 'date' } = {}) => expandEntries([
    { id: 'entry', date, endDate: date, repeat: { frequency, count, until, pattern } }
  ], '2026-01-01', '2029-12-31').map(item => item.date);
  assert.deepEqual(dates('2026-12-31', 'daily', { until: '2027-01-02' }), ['2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(dates('2026-12-31', 'fortnightly', { count: 2 }), ['2026-12-31', '2027-01-14']);
  assert.deepEqual(dates('2026-01-31', 'quarterly', { count: 3 }), ['2026-01-31', '2026-04-30', '2026-07-31']);
  assert.deepEqual(dates('2026-08-31', 'semiannual', { count: 3 }), ['2026-08-31', '2027-02-28', '2027-08-31']);
  assert.deepEqual(dates('2028-02-29', 'annually', { count: 2 }), ['2028-02-29', '2029-02-28']);
  assert.deepEqual(dates('2026-01-30', 'monthly', { count: 3, pattern: 'weekday' }), ['2026-01-30', '2026-02-27', '2026-03-27']);
});

test('calendar import previews and selects events, preserves supported repeats, and skips duplicates', { timeout: 15000 }, async t => {
  const base = await startPrivateServer(t);
  const signIn = async (username, password) => {
    const response = await fetch(base + '/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    return response.headers.get('set-cookie').split(';')[0];
  };
  const cookie = await signIn('owner', 'integration-test-password');
  const app = (path, method = 'GET', body, session = cookie) => fetch(base + path, {
    method, headers: { Cookie: session, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const calendar = async () => (await (await app('/api/calendar')).json()).entries;
  const person = await (await app('/api/members', 'POST', { name: 'Sam', color: '#c31a83' })).json();
  const text = [
    'BEGIN:VCALENDAR','VERSION:2.0',
    'BEGIN:VEVENT','UID:summer-1','DTSTART:20260716T110000Z','DTEND:20260716T120000Z','SUMMARY:Trip\\, out',
    'DESCRIPTION:One\\nTwo','LOCATION:Town Hall','END:VEVENT',
    'BEGIN:VEVENT','UID:summer-break','DTSTART;VALUE=DATE:20260717','DTEND;VALUE=DATE:20260720','SUMMARY:Summer break','END:VEVENT',
    'BEGIN:VEVENT','UID:practice','DTSTART;TZID=GMT Standard Time:20260717T143000','DTEND;TZID=GMT Standard Time:20260717T150000',
    'RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=FR','EXDATE;TZID=Europe/London:20260724T143000','SUMMARY:Weekly','  practice','END:VEVENT',
    'BEGIN:VEVENT','UID:practice','RECURRENCE-ID;TZID=Europe/London:20260731T143000','DTSTART;TZID=Europe/London:20260801T143000',
    'DTEND;TZID=Europe/London:20260801T150000','SUMMARY:Rescheduled practice','END:VEVENT',
    'BEGIN:VEVENT','UID:unsupported','DTSTART;VALUE=DATE:20260720','RRULE:FREQ=WEEKLY;BYDAY=MO,TU','SUMMARY:Unsupported repeat','END:VEVENT',
    'END:VCALENDAR',''
  ].join('\r\n');
  const preview = await (await app('/api/calendar/import/preview', 'POST', { text })).json();
  assert.equal(preview.ready.length, 3);
  assert.equal(preview.skipped.length, 1);
  assert.equal(preview.ready[0].time, '12:00');
  assert.equal(preview.ready[1].endDate, '2026-07-19');
  assert.equal(preview.ready[2].title, 'Weekly practice');
  assert.equal(preview.ready[2].repeat, 'weekly');
  assert.deepEqual(await calendar(), []);

  await app('/api/members/' + person.id + '/login', 'PUT', { username: 'sam', password: 'a-family-member-passphrase' });
  assert.equal((await app('/api/calendar/import/preview', 'POST', { text }, await signIn('sam', 'a-family-member-passphrase'))).status, 403);
  const body = { text, selected: preview.ready.slice(1).map(item => item.key), member: person.id };
  assert.equal((await (await app('/api/calendar/import', 'POST', body)).json()).imported, 2);
  assert.equal((await (await app('/api/calendar/import', 'POST', body)).json()).duplicates, 2);
  const records = await calendar();
  assert.equal(records.length, 2);
  assert.ok(records.every(item => item.people[0] === person.id));
  const series = records.find(item => item.repeat);
  assert.equal(series.exceptions['2026-07-24'], null);
  assert.equal(series.exceptions['2026-07-31'].date, '2026-08-01');
  const next = await (await app('/api/calendar/import/preview', 'POST', { text })).json();
  assert.equal(next.ready.length, 1);
  assert.equal(next.duplicates, 2);
  const ownExport = await (await app('/calendar.ics')).text();
  const ownPreview = await (await app('/api/calendar/import/preview', 'POST', { text: ownExport })).json();
  assert.deepEqual(ownPreview.ready, []);
});

test('catalogue products survive list deletion and trolley ticks have a stable 12-hour window', { timeout: 15000 }, async t => {
  const { trolleyExpiry } = await import('../public/shopping.js');
  const base = await startPrivateServer(t);
  const credentials = await fetch(base + '/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'integration-test-password' })
  });
  const cookie = credentials.headers.get('set-cookie').split(';')[0];
  const app = async (path, method = 'GET', body) => {
    const response = await fetch(base + '/api/household' + path, {
      method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const makeList = name => app('/lists', 'POST', { kind: 'shopping', name });
  const source = '/lists/' + (await makeList('Source')).id;
  const destination = '/lists/' + (await makeList('Destination')).id;
  const created = await app(source + '/rows', 'POST', { name: 'Oat milk', packSize: '1 litre', offers: [
    { store: 'Tesco', aisle: '4', url: 'https://example.com/oat-milk', price: 180 }
  ] });
  await app(source, 'DELETE');
  const catalogue = await app('');
  assert.ok(catalogue.products.some(product => product.id === created.productId && product.size === '1 litre'));
  const added = await app(destination + '/rows', 'POST', { productId: created.productId });
  assert.equal(added.name, 'Oat milk');
  assert.equal(added.checked, false);
  assert.notEqual(added.id, created.id);
  assert.deepEqual(added.offers, created.offers);
  const duplicate = await app(destination + '/rows', 'POST', { productId: created.productId });
  assert.equal(duplicate.id, added.id);
  assert.equal(duplicate.alreadyOnList, true);

  const endpoint = destination + '/rows/' + added.id;
  const ticked = await app(endpoint, 'PATCH', { checked: true });
  assert.equal(trolleyExpiry(ticked) - Date.parse(ticked.checkedAt), 12 * 60 * 60 * 1000);
  assert.equal((await app(endpoint, 'PATCH', { checked: true })).checkedAt, ticked.checkedAt);
  const edited = await app(endpoint, 'PUT', { ...ticked, quantity: '2 cartons' });
  assert.equal(edited.checkedAt, ticked.checkedAt);
  const restored = await app(destination + '/rows', 'POST', { productId: created.productId });
  assert.equal(restored.id, added.id);
  assert.equal(restored.checked, false);
  assert.equal(trolleyExpiry(restored), Infinity);
  assert.equal(restored.quantity, '2 cartons');
});

test('family profiles accept custom colours after all suggested colours are used', { timeout: 15000 }, async t => {
  const { defaultColours, readableColour } = await import('../public/colors.js');
  const base = await startPrivateServer(t);
  const credentials = await fetch(base + '/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'integration-test-password' })
  });
  const cookie = credentials.headers.get('set-cookie').split(';')[0];
  const add = (name, color) => fetch(base + '/api/members', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, color })
  });
  for (const [index, colour] of defaultColours.slice(1).entries()) {
    assert.equal((await add('Member ' + index, colour)).status, 200);
  }
  const custom = await add('Custom colour', '#FFFF00');
  assert.equal(custom.status, 200);
  assert.equal((await custom.json()).color, '#ffff00');
  assert.equal((await add('Duplicate', '#ffff00')).status, 400);
  assert.equal((await add('Invalid', '#12;456')).status, 400);
  assert.equal(readableColour('#ffff00').ink, '#000000');
  assert.notEqual(readableColour('#ffff00').accent, '#ffff00');
  assert.equal(readableColour('#001122').ink, '#ffffff');
});

test('linked widgets scope credentials and update shopping and individual reminder occurrences', { timeout: 15000 }, async t => {
  const { createHash, randomBytes } = await import('node:crypto');
  const { addDays } = await import('../calendar.js');
  const base = await startPrivateServer(t);
  const widget = '/api/v1/widgets';
  const call = (path, method = 'GET', body, credential) => fetch(base + path, {
    method,
    headers: { ...credential, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const session = async (username, password) => {
    const response = await call('/session', 'POST', { username, password });
    assert.equal(response.status, 200);
    return { Cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  const owner = await session('owner', 'integration-test-password');
  const web = (path, method, body) => call(path, method, body, owner);
  const person = await (await web('/api/members', 'POST', { name: 'Sam', color: '#a25477' })).json();
  await web('/api/members/' + person.id + '/login', 'PUT', { username: 'sam', password: 'widget-member-password' });
  const member = await session('sam', 'widget-member-password');
  const verifier = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  assert.equal((await call(widget + '/pair/approve', 'POST', { challenge })).status, 401);
  assert.equal((await call(widget + '/pair/exchange', 'POST', { verifier })).status, 404);
  assert.equal((await call(widget + '/pair/approve', 'POST', { challenge }, member)).status, 200);
  const exchanged = await call(widget + '/pair/exchange', 'POST', { verifier });
  assert.equal(exchanged.status, 200);
  assert.equal(exchanged.headers.get('cache-control'), 'no-store');
  const { token, username, expires } = await exchanged.json();
  assert.equal(username, 'sam');
  assert.ok(expires > Date.now());
  assert.equal((await call(widget + '/pair/exchange', 'POST', { verifier })).status, 404);
  const auth = { Authorization: 'Bearer ' + token };
  const native = (path, method, body) => call(widget + path, method, body, auth);
  assert.equal((await call('/api/calendar', 'GET', null, auth)).status, 401);
  assert.equal((await call(widget + '/calendar', 'GET', null, member)).status, 401);
  assert.equal((await native('/profile')).status, 200);
  const profile = await (await native('/profile')).json();
  assert.equal(profile.memberId, person.id);
  assert.equal(profile.timezone, 'Europe/London');
  assert.equal((await native('/calendar?from=2000-01-01&to=2029-01-01')).status, 400);

  const today = profile.today;
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);
  const series = await (await web('/api/entries', 'POST', {
    title: 'Feed the cat', kind: 'reminder', date: yesterday, people: ['family'], repeat: { frequency: 'daily' }
  })).json();
  await web('/api/entries', 'POST', { title: 'School break', kind: 'holiday', date: yesterday, endDate: tomorrow, people: [person.id] });
  await web('/api/entries', 'POST', { title: 'Private note omitted', kind: 'reminder', date: today, people: ['family'], notes: 'private note' });
  const week = async () => (await (await native('/calendar?' + new URLSearchParams({ from: today, to: tomorrow, member: person.id }))).json()).entries;
  assert.ok((await week()).some(item => item.kind === 'holiday' && item.date === yesterday && item.endDate === tomorrow));
  assert.ok((await week()).every(item => !('notes' in item)));
  const task = (await week()).find(item => item.seriesId === series.id && item.originalDate === today);
  const command = { checked: true, previous: false, version: task.version, occurrence: today };
  assert.equal((await native('/tasks/' + series.id, 'PATCH', command)).status, 200);
  assert.equal((await native('/tasks/' + series.id, 'PATCH', command)).status, 200);
  assert.equal((await week()).find(item => item.seriesId === series.id && item.originalDate === today).checked, true);
  assert.equal((await week()).find(item => item.seriesId === series.id && item.originalDate === tomorrow).checked, false);
  assert.equal((await native('/tasks/' + series.id, 'PATCH', { ...command, checked: false, previous: true })).status, 409);

  const house = '/api/household';
  const list = await (await web(house + '/lists', 'POST', { name: 'Weekly', kind: 'shopping' })).json();
  const listPath = house + '/lists/' + list.id;
  const item = await (await web(listPath + '/rows', 'POST', { name: 'Milk', quantity: '2 cartons', offers: [] })).json();
  const listURL = '/shopping?list=' + list.id + '&done=1';
  const shopRow = '/shopping/' + list.id + '/' + item.id;
  assert.equal((await (await native(listURL)).json()).remaining, 1);
  assert.equal((await native(shopRow, 'PATCH', { checked: true, previous: false, version: 'stale' })).status, 409);
  assert.equal((await native(shopRow, 'PATCH', { checked: true, previous: false, version: item.version })).status, 200);
  assert.equal((await (await native(listURL)).json()).rows[0].checked, true);
  assert.equal((await (await web(house)).json()).lists.find(row => row.id === list.id).rows[0].checked, true);
  assert.equal((await (await native('/prices')).json()).current.total, null);
  const receipt = (date, price) => ({ store: 'Tesco', purchasedOn: date, total: price, prices: [{ id: item.id, price, type: 'regular' }] });
  assert.equal((await web(listPath + '/receipt', 'POST', receipt(addDays(today, -31), 185))).status, 200);
  assert.equal((await web(listPath + '/receipt', 'POST', receipt(today, 215))).status, 200);
  assert.equal((await web(house + '/basket', 'PUT', { items: [{ id: item.productId, quantity: 2 }] })).status, 200);
  const prices = await (await native('/prices')).json();
  assert.equal(prices.current.total, 215);
  assert.equal(prices.previous.total, null);
  assert.equal(prices.changes[0].name, 'Milk');
  assert.equal(prices.changes[0].difference, 30);
  assert.equal(prices.changes[0].percentage.toFixed(1), '16.2');
  assert.equal(prices.basket[0].difference, 60);

  const devices = await (await call(widget + '/devices', 'GET', undefined, member)).json();
  assert.equal(devices.length, 1);
  assert.deepEqual(await (await web(widget + '/devices')).json(), []);
  await web(widget + '/devices/' + devices[0].id, 'DELETE');
  assert.equal((await native('/profile')).status, 200);
  await call('/session', 'DELETE', undefined, member);
  assert.equal((await native('/profile')).status, 401);
});

test('Docker flag gates TimeTree review and keeps import behind owner approval', { timeout: 15000 }, async t => {
  const disabled = await startPrivateServer(t, { HUDDLE_TIMETREE_MIGRATION: '0' });
  const enabled = await startPrivateServer(t, { HUDDLE_TIMETREE_MIGRATION: '1', HUDDLE_TIMETREE_DIRECT_EXPORT: '0', HUDDLE_TIMEZONE: 'Pacific/Auckland' });
  const direct = await startPrivateServer(t, { HUDDLE_TIMETREE_MIGRATION: '1', HUDDLE_TIMETREE_DIRECT_EXPORT: '1' });
  const prefix = '/migration/timetree';
  const credentials = { username: 'owner', password: 'integration-test-password' };

  async function call(base, path, { method = 'GET', data, cookie, headers } = {}) {
    return fetch(base + path, {
      method, headers: { ...(cookie && { Cookie: cookie }), ...(data && { 'Content-Type': 'application/json' }), ...headers },
      ...(data && { body: JSON.stringify(data) })
    });
  }
  async function signIn(base, account = credentials) {
    const response = await call(base, '/session', { method: 'POST', data: account });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const disabledOwner = await signIn(disabled);
  assert.equal((await call(disabled, prefix + '/', { cookie: disabledOwner })).status, 404);
  assert.equal((await call(disabled, prefix + '/app.js', { cookie: disabledOwner })).status, 404);
  assert.equal((await (await call(disabled, '/session', { cookie: disabledOwner })).json()).timeTreeMigration, undefined);

  assert.equal((await call(enabled, prefix + '/')).status, 401);
  const owner = await signIn(enabled);
  const app = (path, options) => call(enabled, path, { cookie: owner, ...options });
  const member = await (await app('/api/members', { method: 'POST', data: { name: 'Alex', color: '#6c42aa' } })).json();
  const memberCredentials = { username: 'alex', password: 'migration-test-member' };
  await app('/api/members/' + member.id + '/login', { method: 'PUT', data: memberCredentials });
  const memberCookie = await signIn(enabled, memberCredentials);
  assert.equal((await call(enabled, prefix + '/api/config', { cookie: memberCookie })).status, 403);
  assert.equal((await call(enabled, prefix + '/app.js', { cookie: memberCookie })).status, 403);
  assert.equal((await (await call(enabled, '/session', { cookie: memberCookie })).json()).timeTreeMigration, undefined);
  assert.equal((await (await app('/session')).json()).timeTreeMigration, true);

  const page = await app(prefix);
  assert.equal(new URL(page.url).pathname, prefix + '/');
  assert.match(await page.text(), /Move your TimeTree calendar/);
  assert.equal((await app(prefix + '/style.css')).status, 200);
  const config = await (await app(prefix + '/api/config')).json();
  assert.equal(config.localExport, false);
  assert.equal(config.timezone, 'Pacific/Auckland');
  assert.deepEqual(config.members.find(person => person.id === member.id), { id: member.id, name: 'Alex' });
  assert.equal((await app(prefix + '/api/export-timetree', { method: 'POST', data: {} })).status, 403);
  const directOwner = await signIn(direct);
  const directConfig = await (await call(direct, prefix + '/api/config', { cookie: directOwner })).json();
  assert.equal(directConfig.localExport, true);
  const attempt = { method: 'POST', data: {}, headers: { Origin: direct } };
  assert.equal((await call(direct, prefix + '/api/export-timetree', attempt)).status, 401);
  assert.equal((await call(direct, prefix + '/api/export-timetree', { ...attempt, cookie: directOwner,
    headers: { Origin: 'https://other.example' } })).status, 403);
  // Reaches the exporter input validation only after authentication and origin checks.
  const ownerAttempt = await call(direct, prefix + '/api/export-timetree', { ...attempt, cookie: directOwner });
  assert.equal(ownerAttempt.status, 400);
  assert.match((await ownerAttempt.json()).error, /calendar code/);

  const text = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:migration-check', 'SUMMARY:School trip',
    'CATEGORIES:Alex', 'DTSTART;VALUE=DATE:20270803', 'DTEND;VALUE=DATE:20270804', 'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n');
  const source = { sources: [{ name: 'school.ics', text }], timezone: 'invalid ignored override' };
  assert.equal((await app(prefix + '/api/review', { method: 'POST', data: source, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const prepared = await (await app(prefix + '/api/download', { method: 'POST', data: source })).json();
  assert.equal(prepared.timezone, 'Pacific/Auckland');
  assert.equal(prepared.files.length, 1);
  assert.equal(prepared.files[0].group, 'Alex');
  const importData = { text: prepared.files[0].text, member: member.id };
  const preview = await (await app('/api/calendar/import/preview', { method: 'POST', data: importData })).json();
  assert.equal(preview.ready.length, 1);
  assert.equal((await (await app('/api/calendar')).json()).entries.length, 0);

  const commit = { ...importData, selected: preview.ready.map(event => event.key) };
  assert.equal((await (await app('/api/calendar/import', { method: 'POST', data: commit })).json()).imported, 1);
  assert.equal((await (await app('/api/calendar/import', { method: 'POST', data: commit })).json()).duplicates, 1);
  const calendar = await (await app('/api/calendar')).json();
  assert.equal(calendar.entries[0].title, 'School trip');
  assert.deepEqual(calendar.entries[0].people, [member.id]);
});
