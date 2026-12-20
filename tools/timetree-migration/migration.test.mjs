import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { parseCalendarImport } from '../../calendar-import.js';
import { asCalendar, downloadsFor, prepareMigration } from './migration.mjs';
import { makeMigrationHandler } from './server.mjs';

const event = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const school = event('UID:practice', 'SUMMARY:Practice', 'CATEGORIES:Sam', 'DTSTART;TZID=Europe/London:20270601T180000',
  'DTEND;TZID=Europe/London:20270601T190000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/London:20270608T180000');
const late = event('UID:overnight', 'SUMMARY:Night train', 'CATEGORIES:Family', 'DTSTART:20270601T233000', 'DTEND:20270602T063000');

test('reuses source event IDs, keeps repeat exceptions and exports only ready groups', () => {
  const changedSchool = [school[0], 'SEQUENCE:1', ...school.slice(1).map(line => line === 'SUMMARY:Practice' ? 'SUMMARY:Swimming practice' : line)];
  const source = { name: 'timetree.ics', text: asCalendar([school, late, changedSchool]) };
  const { rows, duplicates, clean } = prepareMigration([source]);
  assert.equal(duplicates, 1);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.group === 'Sam').title, 'Swimming practice');
  assert.match(rows.find(row => row.group === 'Family').issues.join(), /spanning midnight/);
  const files = downloadsFor(clean);
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'huddle-sam.ics');
  const imported = parseCalendarImport(files[0].text, 'Europe/London');
  assert.equal(imported.candidates[0].value.time, '18:00');
  assert.equal(imported.candidates[0].repeat.frequency, 'weekly');
  assert.equal(imported.candidates[0].exceptions['2027-06-08'], null);
  assert.match(files[0].text, /UID:practice/);

  const repair = rows.find(row => row.group === 'Family');
  const updated = prepareMigration([source], 'Europe/London', { [repair.id]: {
    title: 'Train trip', group: 'Whole family', timing: { allDay: true, holiday: true, date: '2027-06-01', endDate: '2027-06-02' }
  } });
  const holiday = downloadsFor(updated.clean).find(file => file.group === 'Whole family');
  const record = parseCalendarImport(holiday.text, 'Europe/London').candidates[0].value;
  assert.equal(record.kind, 'holiday');
  assert.equal(record.endDate, '2027-06-02');
  assert.match(holiday.text, /UID:overnight/);
});

test('can explicitly leave the first event when a repeat is unsupported', () => {
  const sources = [{ text: asCalendar([event('UID:repeat', 'SUMMARY:Rota', 'DTSTART;VALUE=DATE:20270510', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE')]) }];
  const row = prepareMigration(sources).rows[0];
  assert.equal(row.issues.length, 1);
  const output = downloadsFor(prepareMigration(sources, 'Europe/London', { [row.id]: { once: true } }).clean);
  assert.equal(output.length, 1);
  assert.doesNotMatch(output[0].text, /RRULE/);
  assert.match(output[0].text, /UID:repeat/);
});

test('download batches respect the Family Huddle event limit', () => {
  const clean = new Map([['Many events', Array.from({ length: 2001 }, (_, i) => [event('UID:' + i, 'SUMMARY:Event', 'DTSTART;VALUE=DATE:20270301')])]]);
  const files = downloadsFor(clean);
  assert.deepEqual(files.map(file => file.count), [2000, 1]);
  assert.ok(files.every(file => parseCalendarImport(file.text, 'Europe/London').skipped.length === 0));
});

test('direct export requires opt-in and a same-origin request', async t => {
  let calls = 0;
  const adapter = async payload => {
    calls++;
    assert.equal(payload.calendar, 'sample');
    return { name: 'timetree.ics', text: asCalendar([school]) };
  };
  const start = async (offline, household) => {
    const server = createServer(makeMigrationHandler({ offline, household, exportCalendar: adapter }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
  };
  const local = await start(false);
  const preview = await start(true);
  const household = { timezone: 'Europe/London', members: () => [] };
  const embedded = await start(false, household);
  const embeddedOffline = await start(true, household);
  const run = (origin, headerOrigin) => fetch(origin + '/api/export-timetree', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: headerOrigin },
    body: JSON.stringify({ calendar: 'sample', email: 'sample@example.com', password: 'test-only' })
  });
  assert.equal((await run(local, 'http://example.com')).status, 403);
  assert.equal((await run(preview, preview)).status, 403);
  const allowed = await run(local, local);
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).name, 'timetree.ics');
  assert.equal((await run(embedded, 'https://wrong.example')).status, 403);
  assert.equal((await run(embedded, embedded.replace('http:', 'https:'))).status, 200);
  assert.equal((await run(embeddedOffline, embeddedOffline.replace('http:', 'https:'))).status, 403);
  const config = await (await fetch(embedded + '/api/config')).json();
  assert.equal(config.embedded, true);
  assert.equal(config.localExport, true);
  assert.equal(calls, 2);
});
