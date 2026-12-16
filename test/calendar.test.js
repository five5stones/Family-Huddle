import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { acceptedStep, totp } from '../two-factor.js';

async function startPrivateServer(t) {
  const directory = await mkdtemp(join(tmpdir(), 'huddle-test-'));
  const child = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, HUDDLE_PASSWORD: 'integration-test-password', HUDDLE_DATA_DIR: directory, HUDDLE_TIMEZONE: 'Europe/London', PORT: '0', HOST: '127.0.0.1' },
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
