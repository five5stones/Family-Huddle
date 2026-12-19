import { randomUUID } from 'node:crypto';
import { constants, createReadStream, existsSync, openSync, closeSync, fsyncSync, copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backup, DatabaseSync } from 'node:sqlite';

const maximum = 128 * 1024 * 1024;
const backupName = /^family-huddle-(?:recovery-)?[0-9T-Z-]+-[a-f0-9]{8}\.sqlite$/;

function problem(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function flush(path) {
  const descriptor = openSync(path, 'r');
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
}

function saveState(path, value) {
  const temporary = path + '.' + randomUUID();
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

function stateAt(path, fallback = {}) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function validateSnapshot(path, demo, ownerUsername) {
  let file;
  try {
    file = new DatabaseSync(path, { readOnly: true });
    file.exec('PRAGMA trusted_schema=OFF');
    if (file.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') problem('The backup failed its SQLite integrity check.');
    if (file.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger', 'view') LIMIT 1").get()) problem('This backup contains an unsupported database schema.');
    const tables = new Set(file.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
    if (!['entries', 'members', 'settings'].every(name => tables.has(name)) ||
        !file.prepare("SELECT 1 FROM settings WHERE key='initialized' AND value='1'").get() ||
        !file.prepare("SELECT 1 FROM members WHERE id='family'").get()) problem('This file is not a Family Huddle backup.');
    if (Boolean(file.prepare("SELECT 1 FROM members WHERE id='parent1'").get()) !== demo) problem('Use a backup from the same app mode.');
    if (tables.has('member_accounts') && file.prepare('SELECT 1 FROM member_accounts WHERE username = ?').get(ownerUsername)) {
      problem('A family member in this backup uses the owner username configured for this installation.');
    }
    const count = table => file.prepare('SELECT count(*) AS total FROM ' + table).get().total;
    // Verify stored records are readable before making the backup eligible to restore.
    const rows = ['entries', 'birthdays', 'household_rows'].filter(name => tables.has(name));
    for (const name of rows) {
      for (const row of file.prepare('SELECT payload FROM ' + name).iterate()) {
        const value = JSON.parse(row.payload);
        if (!value?.id || (name === 'entries' && (!value.date || !value.title))) problem('The backup contains invalid calendar or list records.');
      }
    }
    return { entries: count('entries'), members: count('members') - 1, lists: tables.has('household_lists') ? count('household_lists') : 0 };
  } catch (error) {
    if (error.status) throw error;
    problem('This file could not be read as a Family Huddle SQLite backup.');
  } finally { file?.close(); }
}

function snapshotName(prefix = '') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return 'family-huddle-' + prefix + stamp + '-' + randomUUID().slice(0, 8) + '.sqlite';
}

const pendingFile = directory => join(directory, 'restore-pending.sqlite');
const restoreStateFile = directory => join(directory, 'restore-state.json');

export function applyPendingRestore(directory, demo, ownerUsername) {
  const pending = pendingFile(directory);
  if (!existsSync(pending)) return;
  const target = join(directory, 'huddle.sqlite');
  let recoveryName;
  try {
    validateSnapshot(pending, demo, ownerUsername);
    const candidate = new DatabaseSync(pending);
    try {
      candidate.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;');
      const tables = new Set(candidate.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
      if (tables.has('sessions')) candidate.exec('DELETE FROM sessions');
      if (tables.has('two_factor_setup')) candidate.exec('DELETE FROM two_factor_setup');
    } finally { candidate.close(); }

    const recovery = join(directory, 'recovery');
    mkdirSync(recovery, { recursive: true, mode: 0o700 });
    if (existsSync(target)) {
      const current = new DatabaseSync(target);
      try {
        if (current.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('Database is busy.');
      } finally { current.close(); }
      recoveryName = snapshotName('recovery-');
      const file = join(recovery, recoveryName);
      copyFileSync(target, file, constants.COPYFILE_EXCL);
      chmodSync(file, 0o600);
      flush(file);
      flush(recovery);
      for (const suffix of ['-wal', '-shm']) rmSync(target + suffix, { force: true });
    }
    flush(pending);
    renameSync(pending, target);
    flush(directory);
  } catch (error) {
    if (existsSync(pending)) {
      // Leave the live database in place and take the failed file out of the startup path.
      renameSync(pending, join(directory, 'restore-failed-' + randomUUID() + '.sqlite'));
      saveState(restoreStateFile(directory), { status: 'failed', time: new Date().toISOString() });
      console.error('Family Huddle restore failed:', error.message);
      return;
    }
    throw error;
  }
  saveState(restoreStateFile(directory), { status: 'restored', time: new Date().toISOString(), recovery: recoveryName });
}

function cronField(text, min, max) {
  const values = new Set();
  for (const term of text.split(',')) {
    const match = term.match(/^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/);
    if (!match) problem('Use numeric cron fields, with optional ranges, lists and steps.');
    const from = match[1] === '*' ? min : Number(match[1].split('-')[0]);
    const end = match[1] === '*' ? max : Number(match[1].split('-')[1] ?? (match[2] ? max : from));
    const step = Number(match[2] || 1);
    if (from < min || end > max || end < from || step < 1 || step > max - min + 1) problem('A cron field is outside its allowed range.');
    for (let value = from; value <= end; value += step) values.add(value);
  }
  return values;
}

export function cronMatcher(expression) {
  const fields = typeof expression === 'string' && expression.trim().length <= 96 ? expression.trim().split(/\s+/) : [];
  if (fields.length !== 5) problem('Enter five cron fields for minute, hour, day, month and weekday.');
  const sets = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]].map(([min, max], index) => cronField(fields[index], min, max));
  const [minute, hour, day, month, weekday] = sets;
  return date => {
    if (!minute.has(date.getMinutes()) || !hour.has(date.getHours()) || !month.has(date.getMonth() + 1)) return false;
    const byDay = day.has(date.getDate());
    const byWeekday = weekday.has(date.getDay()) || date.getDay() === 0 && weekday.has(7);
    return fields[2].startsWith('*') || fields[4].startsWith('*') ? byDay && byWeekday : byDay || byWeekday;
  };
}

const localSlot = date => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()]
  .map(value => String(value).padStart(2, '0')).join('-');

async function receiveSnapshot(request, destination) {
  if (Number(request.headers['content-length']) > maximum) problem('Choose a SQLite backup up to 128 MB.', 413);
  let size = 0;
  const file = await open(destination, 'wx', 0o600);
  try {
    for await (const chunk of request) {
      size += chunk.length;
      if (size <= maximum) await file.writeFile(chunk);
    }
  } finally { await file.close(); }
  if (size > maximum) problem('Choose a SQLite backup up to 128 MB.', 413);
}

export function backupManager({ directory, db, demo, ownerUsername, timezone, requestRestart }) {
  const fallback = join(directory, 'backups');
  const root = resolve(process.env.HUDDLE_BACKUP_ROOT || fallback);
  if (!process.env.HUDDLE_BACKUP_ROOT) mkdirSync(fallback, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(directory)) {
    if (/^restore-review-[a-f0-9-]{36}\.sqlite$/.test(name)) rmSync(join(directory, name), { force: true });
  }
  const configPath = join(directory, 'backup-schedule.json');
  let config = stateAt(configPath, { enabled: false, cron: '0 3 * * *', folder: '' });
  let match = cronMatcher(config.cron);
  let review;
  let busy = false;
  let restarting = false;

  function folderPath(folder) {
    if (typeof folder !== 'string' || folder.length > 240 || isAbsolute(folder) || folder.includes('\\') ||
      folder.split('/').some(part => part === '..' || part === '.')) problem('Choose a folder under the backup mount.');
    try {
      const realRoot = realpathSync(root);
      const path = realpathSync(join(realRoot, folder));
      const part = relative(realRoot, path);
      if (part === '..' || part.startsWith('../') || isAbsolute(part) || !statSync(path).isDirectory()) problem('Choose a folder under the backup mount.');
      return path;
    } catch (error) {
      if (error.status) throw error;
      problem('This backup folder is unavailable. Check the mount and permissions.', 409);
    }
  }

  function browser(folder) {
    const path = folderPath(folder);
    const directories = [];
    const files = [];
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) directories.push(entry.name);
      if (entry.isFile() && backupName.test(entry.name)) {
        const info = statSync(join(path, entry.name));
        files.push({ name: entry.name, size: info.size, time: info.mtime.toISOString() });
      }
    }
    return { folder, directories: directories.sort(), files: files.sort((a, b) => b.time.localeCompare(a.time)) };
  }

  function safeFile(folder, name) {
    if (typeof name !== 'string' || !backupName.test(name)) problem('Choose a Family Huddle backup file.');
    const path = join(folderPath(folder), name);
    try {
      if (realpathSync(path) !== path || !statSync(path).isFile()) problem('Choose a Family Huddle backup file.');
      return path;
    } catch { problem('This backup file is unavailable.', 404); }
  }

  async function makeBackup(folder, slot) {
    if (busy || restarting) problem('A backup or restore is already running.', 409);
    busy = true;
    let temporary;
    try {
      const path = folderPath(folder);
      temporary = await mkdtemp(join(path, '.huddle-'));
      const working = join(temporary, 'snapshot.sqlite');
      await backup(db, working);
      chmodSync(working, 0o600);
      flush(working);
      const name = snapshotName();
      renameSync(working, join(path, name));
      flush(path);
      config = { ...config, ...(slot ? { lastSlot: slot } : {}), lastRun: { time: new Date().toISOString(), name, folder } };
      saveState(configPath, config);
      return { folder, name };
    } catch (error) {
      config = { ...config, ...(slot ? { lastSlot: slot } : {}), lastRun: { time: new Date().toISOString(), error: error.status ? error.message : 'Backup could not be saved. Check the destination permissions and free space.' } };
      saveState(configPath, config);
      problem(config.lastRun.error, error.status || 409);
    } finally {
      busy = false;
      if (temporary) await rm(temporary, { recursive: true, force: true });
    }
  }

  function removeReview() {
    if (!review) return;
    rmSync(review.path, { force: true });
    review = undefined;
  }

  const timer = setInterval(() => {
    if (review?.expires <= Date.now() && !busy) removeReview();
    if (!config.enabled || busy || restarting || demo) return;
    const date = new Date();
    const slot = localSlot(date);
    if (slot > (config.lastSlot || '') && match(date)) makeBackup(config.folder, slot).catch(error => console.error('Scheduled backup:', error.message));
  }, 10000).unref();

  return {
    get restarting() { return restarting; },
    stop() { clearInterval(timer); },
    async handle(url, request, response, read, send) {
      const path = url.pathname;
      const method = request.method;
      if (demo) problem('Backups and restore are available on a private installation.', 403);
      if (path === '/api/backups' && method === 'GET') {
        return send(response, { config, timezone, restore: stateAt(restoreStateFile(directory), null) });
      }
      if (path === '/api/backups/folders' && method === 'GET') return send(response, browser(url.searchParams.get('folder') || ''));
      if (path === '/api/backups/settings' && method === 'PUT') {
        const { enabled, cron, folder } = await read(request);
        if (busy || restarting) problem('Wait for the current backup or restore to finish.', 409);
        if (typeof enabled !== 'boolean') problem('Choose whether scheduled backups are enabled.');
        const updated = cronMatcher(cron);
        folderPath(folder);
        const next = { ...config, enabled, cron: cron.trim(), folder, lastSlot: localSlot(new Date()) };
        saveState(configPath, next);
        config = next;
        match = updated;
        return send(response, next);
      }
      if (path === '/api/backups/run' && method === 'POST') return send(response, await makeBackup((await read(request)).folder));
      if (path === '/api/backups/download' && method === 'GET') {
        const name = url.searchParams.get('name');
        const recovery = url.searchParams.get('recovery') === '1';
        const record = recovery && stateAt(restoreStateFile(directory), null);
        const file = recovery && record?.recovery === name && backupName.test(name) ?
          join(directory, 'recovery', name) : safeFile(url.searchParams.get('folder') || '', name);
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="' + name + '"',
          'Cache-Control': 'no-store'
        });
        await pipeline(createReadStream(file), response);
        return;
      }
      if (path === '/api/backups/restore/preview' && method === 'POST') {
        if (busy || restarting) problem('A backup or restore is already running.', 409);
        busy = true;
        const path = join(directory, 'restore-review-' + randomUUID() + '.sqlite');
        try {
          if (request.headers['content-type'] === 'application/json') {
            const file = await read(request);
            const source = safeFile(file.folder, file.name);
            if (statSync(source).size > maximum) problem('Choose a SQLite backup up to 128 MB.', 413);
            copyFileSync(source, path, constants.COPYFILE_EXCL);
            chmodSync(path, 0o600);
          } else if (request.headers['content-type'] === 'application/octet-stream') await receiveSnapshot(request, path);
          else problem('Choose a .sqlite backup to review.', 415);
          const details = validateSnapshot(path, demo, ownerUsername);
          removeReview();
          review = { token: randomUUID(), expires: Date.now() + 600000, path };
          return send(response, { token: review.token, details });
        } catch (error) {
          rmSync(path, { force: true });
          throw error;
        } finally { busy = false; }
      }
      if (path === '/api/backups/restore' && method === 'POST') {
        const body = await read(request);
        if (busy || restarting) problem('A backup or restore is already running.', 409);
        if (!review || body.token !== review.token || review.expires <= Date.now()) problem('Review the backup again before restoring.', 409);
        if (body.confirmation !== 'RESTORE') problem('Type RESTORE to confirm replacing the household data.');
        flush(review.path);
        renameSync(review.path, pendingFile(directory));
        flush(directory);
        review = undefined;
        restarting = true;
        response.once('close', requestRestart);
        return send(response, { restarting: true }, 202);
      }
      problem('Page not found.', 404);
    }
  };
}
