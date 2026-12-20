import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asCalendar, downloadsFor, prepareMigration } from './migration.mjs';

const limits = 13 * 1024 * 1024;
const example = asCalendar([
  ['BEGIN:VEVENT','UID:demo-school','SUMMARY:School pickup','CATEGORIES:Alex','DTSTART;TZID=Europe/London:20270322T153000','DTEND;TZID=Europe/London:20270322T160000',
    'RRULE:FREQ=WEEKLY;COUNT=10','EXDATE;TZID=Europe/London:20270405T153000','DESCRIPTION:Wait by the side entrance','END:VEVENT'],
  ['BEGIN:VEVENT','UID:demo-break','SUMMARY:Spring school break','CATEGORIES:Whole family','DTSTART;VALUE=DATE:20270329','DTEND;VALUE=DATE:20270410','END:VEVENT'],
  ['BEGIN:VEVENT','UID:demo-practice','SUMMARY:Football practice','CATEGORIES:Sam','DTSTART;TZID=Europe/London:20270323T173000','DTEND;TZID=Europe/London:20270323T181500','END:VEVENT'],
  ['BEGIN:VEVENT','UID:demo-holiday','SUMMARY:Overnight train','CATEGORIES:Whole family','DTSTART;TZID=Europe/London:20270402T210000','DTEND;TZID=Europe/London:20270403T073000','END:VEVENT'],
  ['BEGIN:VEVENT','UID:demo-pet','SUMMARY:Feed the neighbour’s cat','CATEGORIES:Sam','DTSTART;VALUE=DATE:20270325','RRULE:FREQ=WEEKLY;BYDAY=TH,SU','END:VEVENT'],
  ['BEGIN:VEVENT','UID:demo-dentist','SUMMARY:Dentist','CATEGORIES:Jordan','DTSTART:20270412T101500Z','DTEND:20270412T104500Z','END:VEVENT']
], 'Sample TimeTree export');

function respond(response, status, payload, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self';"
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(payload) : payload);
}

async function body(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Send a JSON request.');
  if (Number(request.headers['content-length']) > limits) throw new Error('These calendar files exceed the upload limit.');
  const pieces = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size <= limits) pieces.push(part);
  }
  if (size > limits) throw new Error('These calendar files exceed the upload limit.');
  try {
    const value = JSON.parse(Buffer.concat(pieces).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error('The request could not be read.'); }
}

function calendarCode(input) {
  if (typeof input !== 'string' || input.length > 1024) throw new Error('Enter the TimeTree calendar code or its web address.');
  let code = input.trim();
  if (code.startsWith('https://')) {
    const url = new URL(code);
    if (url.username || url.password || !['timetreeapp.com', 'www.timetreeapp.com', 'web.timetreeapp.com'].includes(url.hostname)) throw new Error('Use a TimeTree calendar address.');
    code = url.pathname.match(/^\/(?:calendar|calendars)\/([A-Za-z0-9_-]+)\/?$/)?.[1] || '';
  }
  if (!/^[A-Za-z0-9_-]{2,96}$/.test(code)) throw new Error('Use the calendar code from the TimeTree web calendar address.');
  return code;
}

export async function exportTimeTree(account, python = process.env.HUDDLE_MIGRATION_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')) {
  const calendar = calendarCode(account.calendar);
  if (typeof account.email !== 'string' || !/^\S+@\S+\.\S+$/.test(account.email.trim()) || account.email.length > 254 ||
      typeof account.password !== 'string' || !account.password || account.password.length > 1024) {
    throw new Error('Enter the email and password for your TimeTree account.');
  }
  const dir = await mkdtemp(join(tmpdir(), 'huddle-timetree-'));
  const output = join(dir, 'timetree.ics');
  const bridge = fileURLToPath(new URL('./export_bridge.py', import.meta.url));
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(python, [bridge, output], { cwd: dir, stdio: ['pipe', 'ignore', 'ignore'], timeout: 180000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PYTHONNOUSERSITE: '1' } });
      child.stdin.on('error', () => {});
      child.on('error', () => reject(new Error('Python is unavailable. Check the exporter installation and rebuild if you use Docker.')));
      child.on('close', code => {
        if (code === 0) resolve();
        else if (code === 20) reject(new Error('The TimeTree exporter is missing. Check the exporter setup in the README.'));
        else reject(new Error('TimeTree could not be exported. Check the sign-in and calendar code, or load an .ics file.'));
      });
      child.stdin.end(JSON.stringify({ email: account.email.trim(), password: account.password, calendar }));
    });
    const info = await stat(output).catch(() => null);
    if (!info?.isFile() || info.size > limits) throw new Error('The exporter did not produce a supported .ics file.');
    return { name: 'timetree.ics', text: await readFile(output, 'utf8') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function makeMigrationHandler({ offline = false, exportCalendar = exportTimeTree, household } = {}) {
  let busy = false;
  const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']]
  ]);
  const loopback = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;

  return async (request, response, path = new URL(request.url, 'http://localhost').pathname) => {
    const { method } = request;
    try {
      const asset = assets.get(path);
      if (asset && method === 'GET') return respond(response, 200, await readFile(new URL(asset[0], import.meta.url)), asset[1]);
      if (path === '/api/config' && method === 'GET') return respond(response, 200, {
        localExport: !offline,
        ...(household ? { embedded: true, timezone: household.timezone, members: household.members() } : {})
      });
      if (path === '/api/sample' && method === 'GET' && !household) return respond(response, 200, { name: 'sample-timetree.ics', text: example });
      if (method === 'POST' && ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) return respond(response, 403, { error: 'Open the migration tool directly.' });
      if (path === '/api/export-timetree' && method === 'POST') {
        const host = request.headers.host;
        const origin = request.headers.origin;
        const local = loopback.test(host || '') && origin === 'http://' + host;
        const hosted = household && origin === 'https://' + host;
        if (offline || (!local && !hosted)) {
          return respond(response, 403, { error: 'Enable direct export and open the tool over HTTPS or on localhost.' });
        }
        if (busy) return respond(response, 409, { error: 'A TimeTree export is already running.' });
        busy = true;
        try { return respond(response, 200, await exportCalendar(await body(request))); }
        finally { busy = false; }
      }
      if (['/api/review', '/api/download'].includes(path) && method === 'POST') {
        const value = await body(request);
        const { rows, duplicates, clean, timezone } = prepareMigration(value.sources, household?.timezone ?? value.timezone, value.changes);
        return respond(response, 200, { rows, duplicates, timezone, ...(path === '/api/download' ? { files: downloadsFor(clean) } : {}) });
      }
      return respond(response, 404, { error: 'Page not found.' });
    } catch (error) {
      const message = error instanceof RangeError ? 'Choose a valid household time zone.' : error.message;
      return respond(response, 400, { error: message });
    }
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || 4317);
  createServer(makeMigrationHandler({ offline: process.argv.includes('--offline') })).listen(port, '127.0.0.1', function () {
    console.log('TimeTree migration tool: http://127.0.0.1:' + this.address().port + '/');
  });
}
