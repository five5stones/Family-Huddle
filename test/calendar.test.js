import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('calendar exports inclusive holidays and protects private feed and API access', { timeout: 15000 }, async t => {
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
  const url = 'http://127.0.0.1:' + port;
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
