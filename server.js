import { makeSnap } from './snap.js';
import { wallPairing } from './wall-pairing.js';
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addDays, calendarSeries, dateKey, toICalendar, validDate } from './calendar.js';
import { acceptedStep, newSecret } from './two-factor.js';
import { defaultColours, normaliseColour } from './public/colors.js';
import { makeHousehold } from './household.js';
import { receiptOCR } from './receipt-ocr.js';
import { parseCalendarImport } from './calendar-import.js';
import { widgetRoutes } from './widgets.js';
import { makeMigrationHandler } from './tools/timetree-migration/server.mjs';
import { applyPendingRestore, backupManager } from './backups.js';
import { expandEntries, occurrenceDate, recurrenceIndex, repeatOptions } from './public/recurrence.js';

const demo = process.argv.includes('--demo');
const password = process.env.HUDDLE_PASSWORD;
const ownerUsername = process.env.HUDDLE_OWNER_USERNAME?.trim().toLowerCase() || 'owner';
const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;
if (!usernamePattern.test(ownerUsername)) throw new Error('HUDDLE_OWNER_USERNAME must contain 3–32 letters, numbers, dots, underscores or hyphens.');
if (!demo && (!password || password.length < 12 || password.length > 256)) {
  throw new Error('Set HUDDLE_PASSWORD to 12–256 characters, or run npm run dev for a demo.');
}
const timezone = process.env.HUDDLE_TIMEZONE || 'Europe/London';
new Intl.DateTimeFormat('en', { timeZone: timezone });
process.env.TZ = timezone;
const secureCookie = (process.env.HUDDLE_SECURE_COOKIE ?? (demo ? '0' : '1')) === '1';
const directory = resolve(process.env.HUDDLE_DATA_DIR || (demo ? 'data/demo' : 'data/household'));
mkdirSync(directory, { recursive: true, mode: 0o700 });
applyPendingRestore(directory, demo, ownerUsername);
const db = new DatabaseSync(resolve(directory, 'huddle.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS imported_entries (
    source_key TEXT PRIMARY KEY, entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS access_keys (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, label TEXT NOT NULL,
    member TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS member_accounts (
    member_id TEXT PRIMARY KEY REFERENCES members(id),
    username TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_digest TEXT PRIMARY KEY, member_id TEXT REFERENCES member_accounts(member_id) ON DELETE CASCADE,
    owner_key TEXT, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS two_factor (
    subject TEXT PRIMARY KEY, secret TEXT NOT NULL, last_step INTEGER NOT NULL, recovery TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS two_factor_setup (
    token_digest TEXT PRIMARY KEY REFERENCES sessions(token_digest) ON DELETE CASCADE,
    secret TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
`);
const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
const setOnce = db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)');
const selectEntries = db.prepare('SELECT payload FROM entries');
const selectMembers = db.prepare('SELECT * FROM members ORDER BY rowid');
const putEntry = db.prepare('INSERT INTO entries VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
const selectEntry = db.prepare('SELECT payload FROM entries WHERE id = ?');
const putMember = db.prepare('INSERT INTO members VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color');
const members = () => selectMembers.all();
const entries = () => selectEntries.all().map(row => classifyHoliday(JSON.parse(row.payload)))
  .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title));
const previousColors = ['#6152a4', '#2b8279', '#b66738', '#a25477', '#577ab3', '#6b7e36', '#9b504d', '#52616d'];
const colorUpgrades = new Map(previousColors.map((color, index) => [color, defaultColours[index]]));
const today = () => dateKey(new Date());
const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(value).digest('hex');
setOnce.run('owner_password_salt', randomBytes(16).toString('hex'));
const ownerSalt = setting.get('owner_password_salt').value;
const hashPassword = (value, salt) => scryptSync(value, salt, 64).toString('hex');
const ownerHash = demo ? '' : hashPassword(password, ownerSalt);
const ownerKey = digest(ownerUsername + ':' + ownerHash);
const owner = { username: ownerUsername, role: 'owner', memberId: null };
const sessionSeconds = 30 * 24 * 60 * 60;
const flags = '; Path=/; HttpOnly; SameSite=Strict' + (secureCookie ? '; Secure' : '');
const lookupSession = db.prepare(`
  SELECT sessions.member_id, sessions.owner_key, sessions.expires_at, member_accounts.username
  FROM sessions LEFT JOIN member_accounts USING (member_id)
  WHERE token_digest = ? AND expires_at > ?
`);
const deleteSession = db.prepare('DELETE FROM sessions WHERE token_digest = ?');
const deleteMemberSessions = db.prepare('DELETE FROM sessions WHERE member_id = ?');
const lookupAccount = db.prepare('SELECT * FROM member_accounts WHERE username = ?');
const lookupFactor = db.prepare('SELECT * FROM two_factor WHERE subject = ?');
const updateStep = db.prepare('UPDATE two_factor SET last_step = ? WHERE subject = ? AND last_step < ?');
const updateRecovery = db.prepare('UPDATE two_factor SET recovery = ? WHERE subject = ? AND recovery = ?');
const removeFactor = db.prepare('DELETE FROM two_factor WHERE subject = ?');
const accountForMember = db.prepare('SELECT username FROM member_accounts WHERE member_id = ?');
const saveAccount = db.prepare(`
  INSERT INTO member_accounts VALUES (?, ?, ?, ?)
  ON CONFLICT(member_id) DO UPDATE SET username = excluded.username, salt = excluded.salt, password_hash = excluded.password_hash
`);

db.exec('BEGIN IMMEDIATE');
try {
  if (!setting.get('initialized')) {
    putMember.run('family', 'Whole family', defaultColours[0]);
    if (demo) {
      putMember.run('parent1', 'Alex', defaultColours[1]);
      putMember.run('parent2', 'Jordan', defaultColours[2]);
      putMember.run('child1', 'Sam', defaultColours[3]);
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
  if (!setting.get('bright_member_colours')) {
    const updateColor = db.prepare('UPDATE members SET color = ? WHERE color = ?');
    for (const [before, after] of colorUpgrades) updateColor.run(after, before);
    setOnce.run('bright_member_colours', '1');
  }
  const mode = selectMembers.all().some(member => member.id === 'parent1') ? 'demo' : 'household';
  if (demo !== (mode === 'demo')) throw new Error('Use separate storage directories for demo and household data.');
  if (lookupAccount.get(ownerUsername)) throw new Error('The owner username conflicts with an existing member login.');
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

const holidayTypes=['family','leave','school','closure','other']
function classifyHoliday(e){
 if(e.kind!=='holiday'||holidayTypes.includes(e.category))return e
 const school=/^(Bertie|Isaac) · /.test(e.title)&&/Binstead Primary|Ryde School/.test(e.notes||'')
 const category=school?(/development|inset/i.test(e.title)?'closure':'school')
   :/\bannual leave\b/i.test(e.title)?'leave'
   :/\b(holiday|vacation)\b/i.test(e.title)?'family':'other'
 return {...e,category}
}
async function holidayPlanner(request,response,url){
 const body=request.method==='PUT'?await jsonBody(request):null
 if(!body&&request.method!=='GET')throw new RequestError(405,'Unsupported method.')
 const year=String(body?.year||url.searchParams.get('year')||today().slice(0,4))
 if(!/^20\d\d$/.test(year))throw new RequestError(400,'Choose a year from 2000 to 2099.')
 const key='holiday-plan-'+year
 const config=JSON.parse(setting.get(key)?.value||'{"version":"","people":{}}')
 const family=members()
 const send=data=>respond(response,data,200,undefined,{'Cache-Control':'no-store'})
 if(body){
  if(body.action==='settings'){
   if(body.version!==config.version)throw new RequestError(409,'Settings changed. Refresh the planner.')
   const people={}
   for(const m of family.filter(p=>p.id!=='family')){
    const p=body.people?.[m.id]
    if(!p||!['parent','pupil','skip'].includes(p.role)||!Array.isArray(p.work)||!p.work.every(i=>Number.isInteger(i)&&i>=0&&i<=6)||
       !(p.allowance===null||(Number.isFinite(p.allowance)&&p.allowance>=0&&p.allowance<=366))||
       !Array.isArray(p.exempt)||!p.exempt.every(d=>typeof d==='string'&&validDate(d)&&d.startsWith(year+'-')))throw new RequestError(400,'Check working days, allowances and excluded dates.')
    people[m.id]={role:p.role,work:[...new Set(p.work)],allowance:p.allowance,exempt:[...new Set(p.exempt)]}
   }
   db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,JSON.stringify({version:randomUUID(),people}))
   return send({ok:true})
  }
  if(body.action!=='save'||!holidayTypes.includes(body.category))throw new RequestError(400,'Choose a category.')
  const id=body.id||randomUUID()
  const prev=body.id&&JSON.parse(selectEntry.get(id)?.payload||'null')
  if(body.id&&(!prev||prev.kind!=='holiday'||prev.updatedAt!==body.updatedAt))throw new RequestError(409,'This entry changed. Refresh the planner.')
  const value=validateEntry({...body,kind:'holiday',notes:prev?.notes||''},id)
  putEntry.run(id,JSON.stringify(value))
  return send({ok:true})
 }
 const start=year+'-01-01',end=year+'-12-31'
 const all=entries()
 const events=expandEntries(all.filter(e=>e.kind!=='holiday'),start,end)
 const off=[],busy=[]
 for(const e of events){
  if(e.kind==='reminder'&&/\bday off\b/i.test(e.title))off.push([e.date,e.people])
  if(e.kind==='event')busy.push([e.date,e.people])
 }
 const holidays=all.filter(e=>e.kind==='holiday'&&e.date<=end&&e.endDate>=start).map(({notes,...e})=>e)
 return send({today:today(),members:family,holidays,off,busy,config})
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
  const timed = kind === 'event' && body.allDay !== true;
  const time = timed ? body.time : '';
  const endTime = timed ? body.endTime : '';
  const validTime = value => {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return false;
    const local = new Date(date + 'T' + value);
    return local.getHours() * 60 + local.getMinutes() === Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  };
  if (timed && (!validTime(time) || !validTime(endTime) || endTime <= time)) {
    throw new RequestError(400, 'Choose valid local times with the finish after the start.');
  }
  const known = new Set(members().map(member => member.id));
  if (!Array.isArray(people) || !people.length || people.length > known.size || people.some(person => !known.has(person))) {
    throw new RequestError(400, 'Choose at least one family member.');
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > 1000) throw new RequestError(400, 'Keep notes to 1,000 characters.');
  return { id, kind, title, date, endDate, time, endTime, ...(kind==='holiday'&&holidayTypes.includes(body.category)?{category:body.category}:{}), allDay: kind === 'event' && !timed, people: people.includes('family') ? ['family'] : [...new Set(people)], notes, completed: kind === 'reminder' && body.completed === true, updatedAt: now() };
}

function validateRepeat(input, event) {
  if (!input || input.frequency === '') return null;
  const { frequency, pattern, until, count } = input;
  if (event.kind === 'holiday' || !Object.hasOwn(repeatOptions, frequency) ||
    (until && (!validDate(until) || until < event.date)) ||
    (count != null && (!Number.isInteger(count) || count < 1 || count > 10000)) || (until && count)) {
    throw new RequestError(400, 'Choose a valid repeat schedule and end.');
  }
  return { frequency, pattern: ['monthly', 'quarterly', 'semiannual', 'annually'].includes(frequency) && pattern === 'weekday' ? 'weekday' : 'date', until: until || '', count: count || null };
}

function seriesRecord(value, repeat, exceptions = {}) {
  return repeat ? { ...value, repeat, exceptions, completed: false } : value;
}

function seriesMutation(previous, date, body, deleting) {
  const index = recurrenceIndex(previous, date);
  if (index < 0 || !['one', 'future', 'all'].includes(body.scope)) throw new RequestError(400, 'Choose an existing occurrence and editing scope.');
  const exceptions = previous.exceptions || {};
  const write = value => putEntry.run(value.id, JSON.stringify(value));
  const erase = () => db.prepare('DELETE FROM entries WHERE id = ?').run(previous.id);
  if (body.scope === 'one') {
    const value = deleting ? null : validateEntry(body, previous.id);
    if (value?.kind === 'holiday') throw new RequestError(400, 'Use an event or reminder for a recurring occurrence.');
    write({ ...previous, updatedAt: now(), exceptions: { ...exceptions, [date]: value } });
    return value;
  }
  const split = body.scope === 'future' && index > 0;
  if (deleting) {
    if (split) write({ ...previous, updatedAt: now(), repeat: { ...previous.repeat, until: '', count: index }, exceptions: Object.fromEntries(Object.entries(exceptions).filter(([key]) => key < date)) });
    else erase();
    return null;
  }
  const after = validateEntry(body, split ? randomUUID() : previous.id);
  if (body.scope === 'all') {
    const visibleDate = exceptions[date]?.date || date;
    const shift = (Date.parse(after.date) - Date.parse(visibleDate)) / 86400000;
    after.date = addDays(previous.date, shift);
    after.endDate = after.date;
    if (!validDate(after.date)) throw new RequestError(400, 'Choose a valid series start date.');
  }
  let rule = validateRepeat(body.repeat, after);
  if (split && rule?.count && rule.count === previous.repeat.count) {
    rule = { ...rule, count: rule.count - index };
  }
  const remaining = {};
  if (rule) {
    for (const [key, override] of Object.entries(exceptions)) {
      const offset = recurrenceIndex(previous, key) - (split ? index : 0);
      if (offset < 0 || rule.count && offset >= rule.count) continue;
      const next = occurrenceDate(after.date, rule, offset);
      if (rule.until && next > rule.until) continue;
      if (key === date) continue;
      const shifted = override && addDays(next, (Date.parse(override.date) - Date.parse(key)) / 86400000);
      remaining[next] = override ? { ...override, id: after.id, date: shifted, endDate: shifted } : null;
    }
  }
  if (split) write({ ...previous, updatedAt: now(), repeat: { ...previous.repeat, until: '', count: index }, exceptions: Object.fromEntries(Object.entries(exceptions).filter(([key]) => key < date)) });
  write(seriesRecord(after, rule, remaining));
  return after;
}

function sessionToken(request) {
  const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith('huddle='));
  const token = cookie?.slice(7);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function currentUser(request) {
  if (demo) return owner;
  const token = sessionToken(request);
  const session = token && lookupSession.get(digest(token), Date.now());
  if (!session) return null;
  if (session.member_id) return { username: session.username, role: 'member', memberId: session.member_id };
  return session.owner_key === ownerKey ? owner : null;
}

function checkPassword(username, attempt) {
  if (typeof attempt !== 'string' || !attempt || attempt.length > 256) return null;
  const account = username === ownerUsername ? null : lookupAccount.get(username);
  const expected = account?.password_hash || ownerHash;
  const actual = hashPassword(attempt, account?.salt || ownerSalt);
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))) return null;
  if (account) return { username, role: 'member', memberId: account.member_id };
  return username === ownerUsername ? owner : null;
}

function enforceAttemptLimit() {
  while (loginAttempts.length && loginAttempts[0] < Date.now() - 60_000) loginAttempts.shift();
  if (loginAttempts.length >= maxLoginAttempts) throw new RequestError(429, 'Try again in a minute.');
}

function rejectAttempt(message) {
  loginAttempts.push(Date.now());
  throw new RequestError(401, message);
}

function verifySecondFactor(factor, input) {
  if (typeof input !== 'string' || input.length > 32) return false;
  const code = input.trim().toUpperCase();
  const step = acceptedStep(factor.secret, code, factor.last_step);
  if (step !== null) return Boolean(updateStep.run(step, factor.subject, step).changes);
  const recovery = JSON.parse(factor.recovery);
  const hashed = digest(code.replaceAll('-', ''));
  if (!recovery.includes(hashed)) return false;
  return Boolean(updateRecovery.run(JSON.stringify(recovery.filter(value => value !== hashed)), factor.subject, factor.recovery).changes);
}

function issueSession(response, user, previousToken) {
  if (previousToken) deleteSession.run(digest(previousToken));
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(digest(token), user.memberId,
    user.memberId ? null : ownerKey, Date.now() + sessionSeconds * 1000);
  return respond(response, {}, 200, undefined, { 'Set-Cookie': 'huddle=' + token + '; Max-Age=' + sessionSeconds + flags });
}

function invalidateOtherSessions(user, keep) {
  db.prepare('DELETE FROM sessions WHERE member_id IS ? AND token_digest <> ?').run(user.memberId, keep);
}

async function twoFactorSettings(request, response, path, method, user) {
  if (demo) throw new RequestError(403, 'Two-factor authentication is available on a password-protected installation.');
  const subject = user.memberId || 'owner';
  const factor = lookupFactor.get(subject);
  const sessionDigest = digest(sessionToken(request));
  if (path === '/session/two-factor' && method === 'GET') return respond(response, { enabled: Boolean(factor) });
  if (path === '/session/two-factor/setup' && method === 'POST') {
    if (factor) throw new RequestError(409, 'Two-factor authentication is already on.');
    const { password: attempt } = await jsonBody(request);
    enforceAttemptLimit();
    if (!checkPassword(user.username, attempt)) rejectAttempt('Incorrect password.');
    const secret = newSecret();
    db.prepare('INSERT OR REPLACE INTO two_factor_setup VALUES (?, ?, ?)').run(sessionDigest, secret, Date.now() + 10 * 60_000);
    return respond(response, { secret, uri: 'otpauth://totp/Family%20Huddle:' + encodeURIComponent(user.username) + '?secret=' + secret + '&issuer=Family%20Huddle' });
  }
  if (path === '/session/two-factor/enable' && method === 'POST') {
    const { code } = await jsonBody(request);
    enforceAttemptLimit();
    const setup = db.prepare('SELECT secret FROM two_factor_setup WHERE token_digest = ? AND expires_at > ?').get(sessionDigest, Date.now());
    if (!setup) throw new RequestError(400, 'Setup expired. Start again.');
    const step = acceptedStep(setup.secret, typeof code === 'string' ? code.trim() : code);
    if (step === null) rejectAttempt('Incorrect authenticator code.');
    const codes = Array.from({ length: 8 }, () => {
      const code = randomBytes(8).toString('hex').toUpperCase();
      return code.match(/.{4}/g).join('-');
    });
    db.exec('BEGIN IMMEDIATE');
    try {
      if (lookupFactor.get(subject)) throw new RequestError(409, 'Two-factor authentication is already on.');
      db.prepare('INSERT INTO two_factor VALUES (?, ?, ?, ?)').run(subject, setup.secret, step, JSON.stringify(codes.map(code => digest(code.replaceAll('-', '')))));
      db.prepare('DELETE FROM two_factor_setup WHERE token_digest = ?').run(sessionDigest);
      invalidateOtherSessions(user, sessionDigest);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return respond(response, { recoveryCodes: codes });
  }
  if (path === '/session/two-factor' && method === 'DELETE') {
    const { password: attempt, code } = await jsonBody(request);
    enforceAttemptLimit();
    if (!checkPassword(user.username, attempt)) rejectAttempt('Incorrect password.');
    if (!factor) throw new RequestError(409, 'Two-factor authentication is already off.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const latest = lookupFactor.get(subject);
      if (!latest || !verifySecondFactor(latest, code)) rejectAttempt('Incorrect or already used code.');
      removeFactor.run(subject);
      invalidateOtherSessions(user, sessionDigest);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return respond(response, {});
  }
  throw new RequestError(404, 'Page not found.');
}

async function jsonBody(request, maximum = 32000) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, 'Send JSON.');
  let body = '';
  request.setEncoding('utf8');
  for await (const part of request) {
    body += part;
    if (body.length > maximum) throw new RequestError(413, 'Request too large.');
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

const household = makeHousehold(db, demo, today);
const handleWidgets = widgetRoutes({ db, demo, digest, sessionToken, lookupSession, ownerKey, owner, entries, members,
  household, today, timezone, validDate, addDays, selectEntry, putEntry, seriesMutation, read: jsonBody, send: respond });
const timeTreePath = '/migration/timetree';
const timeTreeMigration = !demo && process.env.HUDDLE_TIMETREE_MIGRATION === '1'
  ? makeMigrationHandler({
      offline: process.env.HUDDLE_TIMETREE_DIRECT_EXPORT !== '1',
      household: { timezone, members: () => members().map(({ id, name }) => ({ id, name })) }
    })
  : null;
const handleOCR = receiptOCR(db, demo);
const backups = backupManager({ directory, db, demo, ownerUsername, timezone, requestRestart });
const findImport = db.prepare('SELECT 1 FROM imported_entries WHERE source_key = ?');
const rememberImport = db.prepare('INSERT INTO imported_entries VALUES (?, ?)');

function calendarImport(body, commit) {
  if (typeof body.text !== 'string' || Buffer.byteLength(body.text) > 1024 * 1024) {
    throw new RequestError(413, 'Choose an iCalendar file up to 1 MB.');
  }
  const people = [body.member || 'family'];
  if (!members().some(person => person.id === people[0])) throw new RequestError(400, 'Choose a family member.');
  let parsed;
  try { parsed = parseCalendarImport(body.text, timezone); }
  catch (error) { throw new RequestError(400, error.message); }
  if (commit && (!Array.isArray(body.selected) || !body.selected.length || body.selected.length > 2000 ||
    body.selected.some(key => typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)))) {
    throw new RequestError(400, 'Select at least one event from the preview.');
  }
  const selected = new Set(body.selected);
  const ownBirthdays = new Set(household.birthdays().map(item => item.id));
  const seen = new Set();
  const ready = [];
  let duplicates = 0;
  let imported = 0;
  if (commit) db.exec('BEGIN IMMEDIATE');
  try {
    for (const candidate of parsed.candidates) {
      if (commit && !selected.has(candidate.key)) continue;
      if (seen.has(candidate.key) || findImport.get(candidate.key) ||
        candidate.sourceId && (selectEntry.get(candidate.sourceId) || ownBirthdays.has(candidate.sourceId))) {
        duplicates++;
        continue;
      }
      const id = randomUUID();
      let record;
      try {
        const value = validateEntry({ ...candidate.value, people }, id);
        const repeat = validateRepeat(candidate.repeat, value);
        const exceptions = Object.create(null);
        record = seriesRecord(value, repeat, exceptions);
        for (const [date, override] of Object.entries(candidate.exceptions)) {
          if (!repeat || recurrenceIndex(record, date) < 0) throw new RequestError(400, 'An exception uses an unsupported date or repeat pattern.');
          const exception = override && validateEntry({ ...override, people }, id);
          if (exception?.kind === 'holiday') throw new RequestError(400, 'This series has an unsupported multi-day exception.');
          exceptions[date] = exception;
        }
      } catch (error) {
        if (!error.status) throw error;
        parsed.skipped.push({ title: candidate.value.title, reason: error.message });
        continue;
      }
      seen.add(candidate.key);
      if (commit) {
        putEntry.run(id, JSON.stringify(record));
        rememberImport.run(candidate.key, id);
        imported++;
      } else {
        ready.push({ key: candidate.key, title: record.title, date: record.date, endDate: record.endDate, time: record.time, endTime: record.endTime,
          repeat: record.repeat?.frequency || '', defaultDuration: candidate.value.defaultDuration });
      }
    }
    if (commit) db.exec('COMMIT');
  } catch (error) {
    if (commit) db.exec('ROLLBACK');
    throw error;
  }
  return { ready, duplicates, skipped: parsed.skipped, imported };
}

db.exec(`
 CREATE TABLE IF NOT EXISTS meal_plan(date TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS meal_history(normalised TEXT PRIMARY KEY, name TEXT NOT NULL, last_used INTEGER NOT NULL);
`);
const assets = new Map([
  ['/snap', ['index.html', 'text/html; charset=utf-8']],
  ...['holidays.js','holidays.css','snap.js','snap-days.js','snap.css'].map(f=>['/'+f,[f,f.endsWith('.js')?'text/javascript':'text/css']]),
  ['/meals', ['index.html', 'text/html; charset=utf-8']],
  ['/meals.js', ['meals.js', 'text/javascript; charset=utf-8']],
  ['/meals.css', ['meals.css', 'text/css; charset=utf-8']],
  ['/jsQR.js', ['jsQR.js', 'text/javascript; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/kiosk', ['index.html', 'text/html; charset=utf-8']],
  ['/holidays', ['index.html', 'text/html; charset=utf-8']],
  ['/lists', ['index.html', 'text/html; charset=utf-8']],
  ['/lists.js', ['lists.js', 'text/javascript; charset=utf-8']],
  ['/shopping.js', ['shopping.js', 'text/javascript; charset=utf-8']],
  ['/recurrence.js', ['recurrence.js', 'text/javascript; charset=utf-8']],
  ['/birthdays.js', ['birthdays.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/backups.js', ['backups.js', 'text/javascript; charset=utf-8']],
  ['/colors.js', ['colors.js', 'text/javascript; charset=utf-8']],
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
  return { from, to, includes: item => !member || item.people.includes(member) || item.people.includes('family') };
}

const snap=makeSnap({directory,today,validDate,jsonBody,respond,RequestError});
const wall = wallPairing({currentUser,sessionToken,lookupSession,digest,ownerKey,jsonBody,respond});
async function handle(request, response) {
  if (backups.restarting) throw new RequestError(503, 'Family Huddle is restarting to restore a backup.');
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
  if (path.startsWith('/api/wall/')) return wall.route(request,response,path);
  if (path === '/session') {
    if (method === 'GET') {
      const user = currentUser(request);
      return respond(response, { signedIn: Boolean(user), user, demo,
        ...(timeTreeMigration && user?.role === 'owner' ? { timeTreeMigration: true } : {}) });
    }
    if (method === 'DELETE') {
      const token = sessionToken(request);
      if (token) deleteSession.run(digest(token));
      return respond(response, {}, 200, undefined, { 'Set-Cookie': 'huddle=; Max-Age=0' + flags });
    }
    if (method === 'POST') {
      if (demo) return respond(response, {});
      const attempt = await jsonBody(request);
      enforceAttemptLimit();
      const username = typeof attempt.username === 'string' ? attempt.username.trim().toLowerCase() : ownerUsername;
      const user = checkPassword(username, attempt.password);
      if (!user) rejectAttempt('Incorrect username or password.');
      const factor = lookupFactor.get(user.memberId || 'owner');
      if (factor) {
        if (attempt.code === undefined) return respond(response, { requiresTwoFactor: true });
        if (!verifySecondFactor(factor, attempt.code)) rejectAttempt('Incorrect or already used code.');
      }
      return issueSession(response, user, sessionToken(request));
    }
  }

  if (path === timeTreePath || path.startsWith(timeTreePath + '/')) {
    if (!timeTreeMigration) throw new RequestError(404, 'Page not found.');
    const user = currentUser(request);
    if (!user) throw new RequestError(401, 'Sign in to Family Huddle.');
    if (user.role !== 'owner') throw new RequestError(403, 'Only the household owner can use the migration tool.');
    if (path === timeTreePath && method === 'GET') {
      response.writeHead(308, { Location: timeTreePath + '/' });
      return response.end();
    }
    return timeTreeMigration(request, response, path.slice(timeTreePath.length));
  }

  if (path === '/api/v1/widgets' || path.startsWith('/api/v1/widgets/')) {
    return handleWidgets(url, request, response, currentUser(request));
  }

  const feed = path.match(/^\/feed\/([a-f0-9]{64})\.ics$/);
  if (path.startsWith('/feed/') || path === '/api/v1/calendar') {
    if (!['GET', 'HEAD'].includes(method)) throw new RequestError(405, 'Calendar access is read-only.');
    const token = feed?.[1] || (path === '/api/v1/calendar' && request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]);
    const access = token && keyLookup.get(digest(token), feed ? 'feed' : 'api');
    if (!access) throw new RequestError(path === '/api/v1/calendar' ? 401 : 404, 'Calendar access key is missing or invalid.');
    const { from, to, includes } = limitedCalendar(url, access.member);
    const year = Number(today().slice(0, 4));
    if (feed && !from && !to) {
      return respond(response, method === 'HEAD' ? '' : toICalendar(calendarSeries(entries(), includes).concat(household.birthdaySeries(year)), timezone), 200, 'text/calendar; charset=utf-8');
    }
    const first = from || (to ? to.slice(0, 4) + '-01-01' : year + '-01-01');
    const last = to || (from ? from.slice(0, 4) + '-12-31' : (year + 1) + '-12-31');
    const birthdays = household.birthdayEntries(first, last);
    const records = entries();
    const result = records.filter(item => !item.repeat && (!from || item.endDate >= from) && (!to || item.date <= to) && includes(item));
    result.push(...expandEntries(records.filter(item => item.repeat), first, last).filter(includes), ...birthdays);
    result.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
    if (feed) return respond(response, method === 'HEAD' ? '' : toICalendar(result, timezone), 200, 'text/calendar; charset=utf-8');
    const visibleMembers = access.member ? members().filter(member => member.id === access.member || member.id === 'family' || result.some(item => item.people.includes(member.id))) : members();
    if (method === 'HEAD') { response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); return response.end(); }
    return respond(response, { timezone, members: visibleMembers, entries: result });
  }

  const user = currentUser(request) || wall.allowed(request,path);
  if (!user) throw new RequestError(401, 'Sign in to Family Huddle.');
  if (path === '/api/holidays') return holidayPlanner(request,response,url);
  if (path === '/api/snap') return snap(request,response,user,url);
  if (path === '/api/meals' && method === 'GET') {
    const days = db.prepare('SELECT date, name, version FROM meal_plan ORDER BY date').all();
    const history = db.prepare('SELECT name FROM meal_history ORDER BY last_used DESC, name').all().map(row => row.name);
    return respond(response, { today: today(), days, history }, 200, undefined, { 'Cache-Control': 'no-store' });
  }
  if (path === '/api/meals' && method === 'PUT') {
    const { date, name, version } = await jsonBody(request);
    if (typeof date !== 'string' || !validDate(date) || typeof name !== 'string' || name.length > 140) {
      throw new RequestError(400, 'Choose a valid date and use up to 140 characters.');
    }
    const text = name.trim().replace(/\s+/g, ' ');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = db.prepare('SELECT version FROM meal_plan WHERE date=?').get(date);
      if ((previous?.version ?? null) !== version) throw new RequestError(409, 'Someone changed this meal. Reopen the day to see the latest plan.');
      if (text) {
        db.prepare('INSERT OR REPLACE INTO meal_plan(date,name,version) VALUES(?,?,?)').run(date, text, randomUUID());
        db.prepare('INSERT OR REPLACE INTO meal_history(normalised,name,last_used) VALUES(?,?,?)').run(text.normalize('NFKC').toLowerCase(), text, Date.now());
      } else db.prepare('DELETE FROM meal_plan WHERE date=?').run(date);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return respond(response, { saved: true });
  }
  if (path === '/api/backups' || path.startsWith('/api/backups/')) {
    if (user.role !== 'owner') throw new RequestError(403, 'Only the household owner can manage backups.');
    return backups.handle(url, request, response, jsonBody, respond);
  }
  if (path.startsWith('/session/two-factor')) return twoFactorSettings(request, response, path, method, user);
  const ownerRoute = path === '/api/members' || path.startsWith('/api/members/') ||
    path === '/api/access' || path.startsWith('/api/access/');
  if (ownerRoute && user.role !== 'owner') throw new RequestError(403, 'Only the household owner can make this change.');
  const login = path.match(/^\/api\/members\/([a-f0-9-]{36})\/login$/);
  if (login) {
    if (demo) throw new RequestError(403, 'Individual logins are available on a password-protected installation.');
    const id = login[1];
    if (!members().some(member => member.id === id)) throw new RequestError(404, 'Member not found.');
    if (method === 'GET') return respond(response, accountForMember.get(id) || null);
    if (method === 'DELETE') {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM member_accounts WHERE member_id = ?').run(id);
        removeFactor.run(id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return respond(response, {});
    }
    if (method === 'PUT') {
      const body = await jsonBody(request);
      const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      if (!usernamePattern.test(username)) throw new RequestError(400, 'Use 3–32 letters, numbers, dots, underscores or hyphens for the username.');
      if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 256) {
        throw new RequestError(400, 'Use a password of 12–256 characters.');
      }
      const salt = randomBytes(16).toString('hex');
      const hash = hashPassword(body.password, salt);
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = lookupAccount.get(username);
        if (username === ownerUsername || (existing && existing.member_id !== id)) throw new RequestError(409, 'That username is already taken.');
        saveAccount.run(id, username, salt, hash);
        deleteMemberSessions.run(id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return respond(response, { username });
    }
  }
  if (path === '/api/household/ocr' || path.startsWith('/api/household/ocr/')) {
    return handleOCR(path, request, response, jsonBody, respond, user, household.getReport);
  }
  if (path === '/api/household' || path.startsWith('/api/household/')) {
    return household.handle(path, method, request, response, jsonBody, respond, user, url.searchParams);
  }
  if (['/api/calendar/import/preview', '/api/calendar/import'].includes(path) && method === 'POST') {
    if (user.role !== 'owner') throw new RequestError(403, 'Only the household owner can import an entire calendar.');
    const body = await jsonBody(request, 2 * 1024 * 1024);
    return respond(response, calendarImport(body, path === '/api/calendar/import'));
  }
  if (path === '/api/calendar' && method === 'GET') {
    return respond(response, { timezone, today: today(), members: members(), entries: entries(), birthdays: household.birthdays(), demo });
  }
  if (path === '/calendar.ics' && method === 'GET') {
    return respond(response, toICalendar(calendarSeries(entries(), () => true).concat(household.birthdaySeries(Number(today().slice(0, 4)))), timezone), 200, 'text/calendar; charset=utf-8', { 'Content-Disposition': 'attachment; filename="family-huddle.ics"' });
  }
  const series = path.match(/^\/api\/series\/([a-f0-9-]{36})\/(\d{4}-\d{2}-\d{2})$/);
  if (series && ['PUT', 'DELETE'].includes(method)) {
    const body = await jsonBody(request);
    db.exec('BEGIN IMMEDIATE');
    try {
      const record = selectEntry.get(series[1]);
      if (!record) throw new RequestError(404, 'Series not found.');
      const previous = JSON.parse(record.payload);
      if (body.updatedAt !== previous.updatedAt) throw new RequestError(409, 'This series changed. Reload the calendar before trying again.');
      const value = seriesMutation(previous, series[2], body, method === 'DELETE');
      db.exec('COMMIT');
      return respond(response, value || {});
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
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
    const validated = validateEntry(body, id);
    const value = seriesRecord(validated, validateRepeat(body.repeat, validated));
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
    const color = normaliseColour(body.color);
    if (!name || name.length > 28 || !color) throw new RequestError(400, 'Enter a name of up to 28 characters and choose a colour.');
    if (existing.some(member => member.id !== id && member.color === color)) throw new RequestError(400, 'That colour is already in use.');
    putMember.run(id, name, color);
    return respond(response, { id, name, color });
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
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  handle(request, response).catch(error => {
    if (!error.status) console.error(error);
    if (!response.headersSent) respond(response, { error: error.status ? error.message : 'Something went wrong.' }, error.status || 500);
    else response.end();
  });
});
function requestRestart() {
  backups.stop();
  const timeout = setTimeout(() => server.closeAllConnections(), 10000);
  timeout.unref();
  server.close(() => {
    clearTimeout(timeout);
    db.close();
    process.exit(0);
  });
}

server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => {
  console.log('Family Huddle listening on port ' + server.address().port + (demo ? ' (demo)' : ''));
});
