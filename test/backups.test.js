import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cronMatcher } from '../backups.js';

test('cron matches steps, ranges and either restricted day field', () => {
  const matches = cronMatcher('5/20 8-9 1 * 7');
  assert.ok(matches(new Date(2027, 7, 1, 8, 25)));
  assert.ok(matches(new Date(2027, 7, 8, 9, 45)));
  assert.ok(matches(new Date(2027, 6, 1, 8, 5)));
  assert.ok(!matches(new Date(2027, 7, 2, 8, 5)));
  assert.ok(!matches(new Date(2027, 7, 1, 10, 25)));
  assert.throws(() => cronMatcher('60 3 * * *'));
  assert.throws(() => cronMatcher('0 3 * *'));
});

test('owners can back up and restore a household from a mounted folder', { timeout: 15000 }, async t => {
  const work = await mkdtemp(join(tmpdir(), 'huddle-backups-test-'));
  const mount = join(work, 'mount');
  await mkdir(join(mount, 'snapshots'), { recursive: true });
  const children = [];
  t.after(async () => {
    for (const { child, exited } of children) {
      if (child.exitCode === null) child.kill();
      await exited;
    }
    await rm(work, { recursive: true, force: true });
  });
  let base;
  async function start() {
    const child = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, HUDDLE_OWNER_USERNAME: 'owner', HUDDLE_PASSWORD: 'backup-test-password',
        HUDDLE_DATA_DIR: join(work, 'data'), HUDDLE_BACKUP_ROOT: mount, HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    const exited = once(child, 'exit');
    children.push({ child, exited });
    const port = await Promise.race([
      new Promise(resolve => child.stdout.on('data', data => {
        const match = String(data).match(/listening on port (\d+)/);
        if (match) resolve(match[1]);
      })),
      exited.then(([code]) => { throw new Error('Server exited with ' + code); })
    ]);
    base = 'http://127.0.0.1:' + port;
  }
  await start();
  const api = '/api/backups';
  let session;
  const app = (path, method = 'GET', data, cookie = session) => fetch(base + path, {
    method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
    body: data ? JSON.stringify(data) : undefined
  });
  async function signIn(username, password) {
    const response = await app('/session', 'POST', { username, password }, '');
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  session = await signIn('owner', 'backup-test-password');
  assert.equal((await app(api, 'GET', null, '')).status, 401);
  const member = await (await app('/api/members', 'POST', { name: 'Sam', color: '#a25477' })).json();
  assert.equal((await app('/api/members/' + member.id + '/login', 'PUT', {
    username: 'sam', password: 'backup-test-member'
  })).status, 200);
  const memberSession = await signIn('sam', 'backup-test-member');
  assert.equal((await app(api, 'GET', null, memberSession)).status, 403);

  assert.equal((await app(api + '/folders?folder=..')).status, 400);
  assert.deepEqual((await (await app(api + '/folders')).json()).directories, ['snapshots']);
  const response = await app(api + '/settings', 'PUT', { enabled: true, cron: '0 3 * * *', folder: 'snapshots' });
  assert.equal(response.status, 200);
  const add = title => app('/api/entries', 'POST', { kind: 'reminder', title, date: '2027-08-01', people: ['family'] });
  assert.equal((await add('Before backup')).status, 201);
  const snapshot = await (await app(api + '/run', 'POST', { folder: 'snapshots' })).json();
  assert.match(snapshot.name, /^family-huddle-.*\.sqlite$/);
  assert.equal((await add('After backup')).status, 201);
  const download = await app(api + '/download?' + new URLSearchParams(snapshot));
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.equal(download.headers.get('cache-control'), 'no-store');
  const bytes = await download.arrayBuffer();
  const upload = body => fetch(base + api + '/restore/preview', {
    method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/octet-stream' }, body
  });
  assert.equal((await upload('The wrong file')).status, 400);
  assert.equal((await upload(bytes)).status, 200);
  const review = await (await app(api + '/restore/preview', 'POST', snapshot)).json();
  assert.equal(review.details.entries, 1);
  assert.equal((await app(api + '/restore', 'POST', { token: review.token, confirmation: 'NO' })).status, 400);
  assert.equal((await app(api + '/restore', 'POST', { token: review.token, confirmation: 'RESTORE' })).status, 202);
  assert.deepEqual(await children[0].exited, [0, null]);
  await start();

  assert.equal((await app('/api/calendar')).status, 401);
  session = await signIn('owner', 'backup-test-password');
  const calendar = await (await app('/api/calendar')).json();
  assert.deepEqual(calendar.entries.map(entry => entry.title), ['Before backup']);
  const { restore, config } = await (await app(api)).json();
  assert.equal(config.folder, 'snapshots');
  assert.equal(config.enabled, true);
  assert.equal(restore.status, 'restored');
  const recovery = await app(api + '/download?' + new URLSearchParams({ recovery: 1, name: restore.recovery }));
  assert.equal(recovery.status, 200);
  const recoveryReview = await (await upload(await recovery.arrayBuffer())).json();
  assert.equal(recoveryReview.details.entries, 2);
});
