import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addDays, dateKey, toICalendar, validDate } from './calendar.js';

const demo = process.argv.includes('--demo');
const password = process.env.HUDDLE_PASSWORD;
if (!demo && (!password || password.length < 12)) {
  throw new Error('Set HUDDLE_PASSWORD to at least 12 characters, or run npm run dev for a demo.');
}
const timezone = process.env.HUDDLE_TIMEZONE || 'Europe/London';
new Intl.DateTimeFormat('en', { timeZone: timezone });
process.env.TZ = timezone;
const secureCookie = (process.env.HUDDLE_SECURE_COOKIE ?? (demo ? '0' : '1')) === '1';
const directory = resolve(process.env.HUDDLE_DATA_DIR || (demo ? 'data/demo' : 'data/household'));
mkdirSync(directory, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(directory, 'huddle.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS access_keys (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, label TEXT NOT NULL,
    member TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
  );
`);
const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
const setOnce = db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)');
setOnce.run('secret', randomBytes(32).toString('hex'));
const secret = setting.get('secret').value;
const selectEntries = db.prepare('SELECT payload FROM entries');
const selectMembers = db.prepare('SELECT * FROM members ORDER BY rowid');
const putEntry = db.prepare('INSERT INTO entries VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
const selectEntry = db.prepare('SELECT payload FROM entries WHERE id = ?');
const putMember = db.prepare('INSERT INTO members VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color');
const members = () => selectMembers.all();
const entries = () => selectEntries.all().map(row => JSON.parse(row.payload))
  .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title));
const allColors = ['#6152a4', '#2b8279', '#b66738', '#a25477', '#577ab3', '#6b7e36', '#9b504d', '#52616d'];
const today = () => dateKey(new Date());
const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(value).digest('hex');

db.exec('BEGIN IMMEDIATE');
try {
  if (!setting.get('initialized')) {
    putMember.run('family', 'Whole family', allColors[0]);
    if (demo) {
      putMember.run('parent1', 'Alex', allColors[1]);
      putMember.run('parent2', 'Jordan', allColors[2]);
      putMember.run('child1', 'Sam', allColors[3]);
      const first = today().slice(0, 7) + '-01';
      const sample = [
        ['event', 'School club', 1, 1, '15:30', '16:30', ['child1']],
        ['reminder', 'Put the bins out', 2, 2, '', '', ['family']],
        ['event', 'Family dinner', 4, 4, '18:00', '19:30', ['family']],
        ['holiday', 'Sam off school', 8, 12, '', '', ['child1']],
        ['event', 'Swimming lesson', 9, 9, '16:00', '17:00', ['child1']],
        ['reminder', 'Cat flea treatment', 11, 11, '', '', ['parent1']],
        ['event', 'Dentist', 14, 14, '09:30', '10:00', ['parent2', 'child1']],
        ['event', 'Pizza night', 15, 15, '18:30', '19:30', ['family']],
        ['reminder', 'Return library books', 17, 17, '', '', ['child1']],
        ['holiday', 'Jordan on leave', 19, 22, '', '', ['parent2']],
        ['event', 'Football practice', 20, 20, '16:00', '17:00', ['child1']],
        ['event', 'Coffee with Gran', 23, 23, '10:30', '11:30', ['parent1']],
        ['reminder', 'Put the bins out', 24, 24, '', '', ['family']],
        ['event', 'Sunday lunch', 26, 26, '12:30', '14:00', ['family']]
      ];
      for (const [kind, title, from, to, time, endTime, people] of sample) {
        const id = randomUUID();
        putEntry.run(id, JSON.stringify({ id, kind, title, date: addDays(first, from), endDate: addDays(first, to), time, endTime, people, notes: '', completed: false, updatedAt: now() }));
      }
    }
    setOnce.run('initialized', '1');
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validateEntry(body, id) {
  const { kind, date, people } = body;
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 100) throw new RequestError(400, 'Enter a title of up to 100 characters.');
  if (!['event', 'reminder', 'holiday'].includes(kind) || !validDate(date)) {
    throw new RequestError(400, 'Choose a type and a valid date.');
  }
  const endDate = kind === 'holiday' ? body.endDate : date;
  if (!validDate(endDate) || endDate < date) throw new RequestError(400, 'Choose an end date on or after the start date.');
  const time = kind === 'event' ? body.time : '';
  const endTime = kind === 'event' ? body.endTime : '';
  const validTime = value => {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return false;
    const local = new Date(date + 'T' + value);
    return local.getHours() * 60 + local.getMinutes() === Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  };
  if (kind === 'event' && (!validTime(time) || !validTime(endTime) || endTime <= time)) {
    throw new RequestError(400, 'Choose valid local times with the finish after the start.');
  }
  const known = new Set(members().map(member => member.id));
  if (!Array.isArray(people) || !people.length || people.length > known.size || people.some(person => !known.has(person))) {
    throw new RequestError(400, 'Choose at least one family member.');
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > 1000) throw new RequestError(400, 'Keep notes to 1,000 characters.');
  return { id, kind, title, date, endDate, time, endTime, people: people.includes('family') ? ['family'] : [...new Set(people)], notes, completed: kind === 'reminder' && body.completed === true, updatedAt: now() };
}

function equal(left, right) {
  return timingSafeEqual(Buffer.from(digest(left)), Buffer.from(digest(right)));
}

function signature(expiry) {
  return createHmac('sha256', secret).update(expiry + ':' + digest(password || '')).digest('hex');
}

function signedIn(request) {
  if (demo) return true;
  const cookie = request.headers.cookie?.split('; ').find(value => value.startsWith('huddle='));
  const [expiry, mac] = cookie?.slice(7).split('.') || [];
  return !!(expiry && mac && Number(expiry) > Date.now() && equal(signature(expiry), mac));
}

async function jsonBody(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, 'Send JSON.');
  let body = '';
  for await (const part of request) {
    body += part;
    if (body.length > 32_000) throw new RequestError(413, 'Request too large.');
  }
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new RequestError(400, 'Send a valid JSON object.');
  }
}

function respond(response, body, status = 200, type = 'application/json; charset=utf-8', headers = {}) {
  response.writeHead(status, { 'Content-Type': type, ...headers });
  response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/kiosk', ['index.html', 'text/html; charset=utf-8']],
  ['/holidays', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']]
].map(([url, [file, type]]) => [url, [readFileSync(new URL('./public/' + file, import.meta.url)), type]]));
const keyLookup = db.prepare('SELECT * FROM access_keys WHERE digest = ? AND type = ?');
const loginAttempts = [];
const maxLoginAttempts = 12;

function limitedCalendar(url, member) {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if ((from !== null && !validDate(from)) || (to !== null && !validDate(to)) || (from && to && to < from)) {
    throw new RequestError(400, 'Use dates in YYYY-MM-DD order.');
  }
  return entries().filter(item => (!from || item.endDate >= from) && (!to || item.date <= to) &&
    (!member || item.people.includes(member) || item.people.includes('family')));
}

async function handle(request, response) {
  const { method } = request;
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  if (!['GET', 'HEAD'].includes(method) && ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
    throw new RequestError(403, 'Open Family Huddle directly to make changes.');
  }
  if (assets.has(path) && ['GET', 'HEAD'].includes(method)) {
    const [body, type] = assets.get(path);
    return respond(response, method === 'HEAD' ? '' : body, 200, type);
  }
  if (path === '/session') {
    if (method === 'GET') return respond(response, { signedIn: signedIn(request), demo });
    const flags = '; Path=/; HttpOnly; SameSite=Strict' + (secureCookie ? '; Secure' : '');
    if (method === 'DELETE') return respond(response, {}, 200, undefined, { 'Set-Cookie': 'huddle=; Max-Age=0' + flags });
    if (method === 'POST') {
      if (demo) return respond(response, {});
      const attempt = await jsonBody(request);
      while (loginAttempts.length && loginAttempts[0] < Date.now() - 60_000) loginAttempts.shift();
      if (loginAttempts.length >= maxLoginAttempts) throw new RequestError(429, 'Try again in a minute.');
      if (typeof attempt.password !== 'string' || !equal(attempt.password, password)) {
        loginAttempts.push(Date.now());
        throw new RequestError(401, 'Incorrect household password.');
      }
      const expiry = String(Date.now() + 30 * 86_400_000);
      return respond(response, {}, 200, undefined, { 'Set-Cookie': 'huddle=' + expiry + '.' + signature(expiry) + '; Max-Age=2592000' + flags });
    }
  }

  const feed = path.match(/^\/feed\/([a-f0-9]{64})\.ics$/);
  if (path.startsWith('/feed/') || path === '/api/v1/calendar') {
    if (!['GET', 'HEAD'].includes(method)) throw new RequestError(405, 'Calendar access is read-only.');
    const token = feed?.[1] || (path === '/api/v1/calendar' && request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]);
    const access = token && keyLookup.get(digest(token), feed ? 'feed' : 'api');
    if (!access) throw new RequestError(path === '/api/v1/calendar' ? 401 : 404, 'Calendar access key is missing or invalid.');
    const result = limitedCalendar(url, access.member);
    if (feed) return respond(response, method === 'HEAD' ? '' : toICalendar(result, timezone), 200, 'text/calendar; charset=utf-8');
    const visibleMembers = access.member ? members().filter(member => member.id === access.member || member.id === 'family' || result.some(item => item.people.includes(member.id))) : members();
    if (method === 'HEAD') { response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); return response.end(); }
    return respond(response, { timezone, members: visibleMembers, entries: result });
  }

  if (!signedIn(request)) throw new RequestError(401, 'Sign in to Family Huddle.');
  if (path === '/api/calendar' && method === 'GET') {
    return respond(response, { timezone, today: today(), members: members(), entries: entries(), demo });
  }
  if (path === '/calendar.ics' && method === 'GET') {
    return respond(response, toICalendar(entries(), timezone), 200, 'text/calendar; charset=utf-8', { 'Content-Disposition': 'attachment; filename="family-huddle.ics"' });
  }
  const entry = path.match(/^\/api\/entries\/([a-f0-9-]{36})$/);
  if ((path === '/api/entries' && method === 'POST') || (entry && method === 'PUT')) {
    const id = entry?.[1] || randomUUID();
    const body = await jsonBody(request);
    if (entry) {
      const previous = selectEntry.get(id);
      if (!previous) throw new RequestError(404, 'This entry no longer exists.');
      if (body.updatedAt !== JSON.parse(previous.payload).updatedAt) {
        throw new RequestError(409, 'This entry changed. Reload the calendar before trying again.');
      }
    }
    const value = validateEntry(body, id);
    putEntry.run(id, JSON.stringify(value));
    return respond(response, value, entry ? 200 : 201);
  }
  if (entry && method === 'DELETE') {
    if (!db.prepare('DELETE FROM entries WHERE id = ?').run(entry[1]).changes) throw new RequestError(404, 'This entry no longer exists.');
    return respond(response, {});
  }
  if (path === '/api/members' && ['POST', 'PUT'].includes(method)) {
    const body = await jsonBody(request);
    const id = method === 'POST' ? randomUUID() : body.id;
    const existing = members();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (method === 'PUT' && !existing.some(member => member.id === id)) throw new RequestError(404, 'Member not found.');
    if (!name || name.length > 28 || !allColors.includes(body.color)) throw new RequestError(400, 'Enter a name of up to 28 characters and choose a colour.');
    if (existing.some(member => member.id !== id && member.color === body.color)) throw new RequestError(400, 'That colour is already in use.');
    putMember.run(id, name, body.color);
    return respond(response, { id, name, color: body.color });
  }
  if (path === '/api/access' && method === 'GET') {
    return respond(response, db.prepare('SELECT id, type, label, member FROM access_keys ORDER BY created_at DESC').all());
  }
  if (path === '/api/access' && method === 'POST') {
    const { type, member = '', label } = await jsonBody(request);
    if (!['feed', 'api'].includes(type) || typeof label !== 'string' || !label.trim() || label.trim().length > 60 || typeof member !== 'string' || (member && !members().some(person => person.id === member && person.id !== 'family'))) {
      throw new RequestError(400, 'Choose a name, type, and calendar scope.');
    }
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO access_keys VALUES (?, ?, ?, ?, ?, ?)').run(id, type, label.trim(), member, digest(token), now());
    return respond(response, { id, token }, 201);
  }
  const access = path.match(/^\/api\/access\/([a-f0-9-]{36})$/);
  if (access && method === 'DELETE') {
    db.prepare('DELETE FROM access_keys WHERE id = ?').run(access[1]);
    return respond(response, {});
  }
  throw new RequestError(404, 'Page not found.');
}

const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  handle(request, response).catch(error => {
    if (!error.status) console.error(error);
    if (!response.headersSent) respond(response, { error: error.status ? error.message : 'Something went wrong.' }, error.status || 500);
    else response.end();
  });
});
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => {
  console.log('Family Huddle listening on port ' + server.address().port + (demo ? ' (demo)' : ''));
});
