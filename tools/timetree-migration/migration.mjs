import { createHash } from 'node:crypto';
import { parseCalendarImport } from '../../calendar-import.js';
import { addDays, validDate } from '../../calendar.js';
import { recurrenceIndex } from '../../public/recurrence.js';

const maximumBytes = 1024 * 1024;
const maximumEvents = 2000;
const uid = lines => createHash('sha256').update(lines.join('\n')).digest('hex');
const unescapeText = value => value.replace(/\\([nN,;\\])/g, (_, char) => /n/i.test(char) ? '\n' : char);
const escapeText = value => value.replace(/\\/g, '\\\\').replace(/[\r\n]+/g, '\\n').replace(/([;,])/g, '\\$1');
const eventProperty = /^([\w-]+)((?:;(?:"[^"]*"|[^:"])*)?):(.*)$/;

function collect(lines) {
  let depth = 0;
  const fields = new Map();
  for (const line of lines) {
    if (/^BEGIN:/i.test(line)) depth++;
    else if (/^END:/i.test(line)) depth--;
    else if (depth === 1) {
      const match = line.match(eventProperty);
      if (match && !fields.has(match[1].toUpperCase())) fields.set(match[1].toUpperCase(), match[3]);
    }
  }
  return fields;
}

function unfold(text) {
  return text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function extract(source) {
  if (!source || typeof source.text !== 'string' || !/^\s*BEGIN:VCALENDAR\s*$/im.test(source.text)) {
    throw new Error('Choose an iCalendar (.ics) file.');
  }
  const events = [];
  let event;
  let calendar = false;
  for (const line of unfold(source.text)) {
    if (/^BEGIN:VCALENDAR$/i.test(line)) {
      if (calendar) throw new Error('The file has an incomplete calendar.');
      calendar = true;
    } else if (/^END:VCALENDAR$/i.test(line)) {
      if (!calendar || event) throw new Error('The file has an incomplete calendar.');
      calendar = false;
    } else if (calendar && /^BEGIN:VEVENT$/i.test(line)) {
      if (event) throw new Error('The file has an incomplete event.');
      event = [line];
    } else if (event) {
      event.push(line);
      if (/^END:VEVENT$/i.test(line)) {
        const fields = collect(event);
        events.push({ lines: event, fields, sequence: Number(fields.get('SEQUENCE')) || 0 });
        event = null;
      }
    }
  }
  if (event || calendar) throw new Error('The file has an incomplete event or calendar.');
  return events;
}

function fold(line) {
  let result = '';
  let size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 75) { result += '\r\n '; size = 1; }
    result += char;
    size += bytes;
  }
  return result;
}

export function asCalendar(components, title = 'Family Huddle migration') {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'PRODID:-//Family Huddle//Migration//EN',
    'X-WR-CALNAME:' + escapeText(title), ...components.flat(), 'END:VCALENDAR', ''].map(fold).join('\r\n');
}

function dateFrom(raw) {
  return /^\d{8}/.test(raw || '') ? raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6, 8) : '';
}

function timeFrom(raw) {
  return /T\d{4}/.test(raw || '') ? raw.slice(9, 11) + ':' + raw.slice(11, 13) : '';
}

function labelFrom(fields) {
  return unescapeText((fields.get('CATEGORIES') || '').split(/(?<!\\),/)[0]).trim().slice(0, 100) || 'Whole family';
}

function setProperties(lines, changes) {
  let depth = 0;
  const filtered = lines.filter(line => {
    if (/^BEGIN:/i.test(line)) depth++;
    else if (/^END:/i.test(line)) depth--;
    else if (depth === 1 && Object.hasOwn(changes, line.match(eventProperty)?.[1]?.toUpperCase())) return false;
    return true;
  });
  filtered.splice(1, 0, ...Object.values(changes).filter(Boolean));
  return filtered;
}

function clock(date, time) {
  return date.replaceAll('-', '') + (time ? 'T' + time.replace(':', '') + '00' : '');
}

function adjusted(base, edits, identity) {
  const changes = {};
  if (!base.fields.get('UID')) changes.UID = 'UID:' + identity + '@huddle-migration';
  if (typeof edits.title === 'string') changes.SUMMARY = 'SUMMARY:' + escapeText(edits.title.trim().slice(0, 100));
  if (typeof edits.notes === 'string') changes.DESCRIPTION = 'DESCRIPTION:' + escapeText(edits.notes.slice(0, 1000));
  if (edits.once) Object.assign(changes, { RRULE: null, EXDATE: null, EXRULE: null, RDATE: null, 'RECURRENCE-ID': null });
  if (edits.timing) {
    const { date, endDate, time, endTime, allDay } = edits.timing;
    if (!validDate(date)) throw new Error('Choose a valid start date.');
    changes.DURATION = null;
    if (allDay) {
      if (!validDate(endDate) || endDate < date) throw new Error('Choose a valid last day.');
      changes.DTSTART = 'DTSTART;VALUE=DATE:' + clock(date);
      changes.DTEND = 'DTEND;VALUE=DATE:' + clock(addDays(endDate, 1));
      if (edits.timing.holiday) changes.CATEGORIES = 'CATEGORIES:Holiday';
    } else {
      const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
      if (!validTime(time) || !validTime(endTime) || endTime <= time) throw new Error('Choose a finish time after the start, on the same day.');
      changes.DTSTART = 'DTSTART:' + clock(date, time);
      changes.DTEND = 'DTEND:' + clock(date, endTime);
    }
  }
  return setProperties(base.lines, changes);
}

function check(components, timezone) {
  let result;
  try { result = parseCalendarImport(asCalendar(components), timezone); }
  catch (error) { return { issues: [error.message] }; }
  const candidate = result.candidates[0];
  const issues = result.skipped.map(item => item.reason);
  if (!candidate && !issues.length) issues.push('No importable event in this series.');
  if (candidate) {
    const { value, repeat, exceptions } = candidate;
    if (repeat?.until && repeat.until < value.date) issues.push('The repeat end is before the first event.');
    const record = { ...value, repeat };
    for (const [date, override] of Object.entries(exceptions)) {
      if (recurrenceIndex(record, date) < 0 || override?.kind === 'holiday') issues.push('There is an unsupported repeat exception.');
    }
  }
  return { candidate, issues: [...new Set(issues)] };
}

export function prepareMigration(sources, timeZone = 'Europe/London', changes = {}) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 25) throw new Error('Choose 1–25 .ics files.');
  if (typeof timeZone !== 'string' || timeZone.length > 80) throw new Error('Choose a valid household time zone.');
  const timezone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  if (sources.some(file => typeof file?.text !== 'string') || sources.reduce((sum, file) => sum + Buffer.byteLength(file.text), 0) > 12 * maximumBytes) {
    throw new Error('Choose calendar files totalling up to 12 MB.');
  }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Calendar changes must be an object.');
  const groups = new Map();
  let duplicates = 0;
  let total = 0;
  for (const source of sources) {
    const events = extract(source);
    total += events.length;
    if (total > 6000) throw new Error('Review up to 6,000 calendar events at a time.');
    for (const event of events) {
      const identity = event.fields.get('UID')?.trim();
      const key = uid(identity ? [identity] : event.lines);
      const occurrence = event.fields.get('RECURRENCE-ID') || '';
      let group = groups.get(key);
      if (!group) groups.set(key, group = new Map());
      if (group.has(occurrence)) {
        duplicates++;
        if (group.get(occurrence).sequence >= event.sequence) continue;
      }
      group.set(occurrence, event);
    }
  }

  const rows = [];
  const clean = new Map();
  for (const [key, group] of groups) {
    const edit = Object.hasOwn(changes, key) ? changes[key] || {} : {};
    const master = group.get('');
    const base = master || group.values().next().value;
    const field = base.fields;
    const label = labelFrom(field);
    const target = typeof edit.group === 'string' && edit.group.trim() ? edit.group.trim().slice(0, 100) : label;
    const original = check([...group.values()].map(value => value.lines), timezone).candidate;
    const start = field.get('DTSTART');
    const end = field.get('DTEND');
    const fallbackDate = dateFrom(start);
    const fallbackEnd = dateFrom(end);
    const allDay = !timeFrom(start);
    const originalTiming = original ? { ...original.value, allDay: !original.value.time, holiday: original.value.kind === 'holiday' } : {
      date: fallbackDate, endDate: allDay && fallbackEnd && validDate(fallbackEnd) && fallbackEnd > fallbackDate ? addDays(fallbackEnd, -1) : fallbackDate,
      time: timeFrom(start), endTime: timeFrom(end), allDay, holiday: allDay && fallbackEnd > fallbackDate
    };
    let components;
    let issues;
    try {
      components = [adjusted(base, edit, key), ...(edit.once ? [] : [...group].filter(([occurrence, event]) => occurrence && event !== base).map(([, value]) => value.lines))];
      ({ issues } = check(components, timezone));
    } catch (error) { issues = [error.message]; }
    if (components && Buffer.byteLength(asCalendar(components, target)) > maximumBytes) issues.push('This event series exceeds the Family Huddle file size limit.');
    const timing = edit.timing && typeof edit.timing.date === 'string' ? edit.timing : originalTiming;
    const title = typeof edit.title === 'string' && edit.title.trim() ? edit.title.trim() : unescapeText(field.get('SUMMARY') || 'Untitled event');
    const row = { id: key, title: title.slice(0, 100), notes: (typeof edit.notes === 'string' ? edit.notes : unescapeText(field.get('DESCRIPTION') || '')).slice(0, 1000),
      label, group: target, excluded: edit.excluded === true, issues, timing, once: edit.once === true,
      recurring: group.size > 1 || ['RRULE', 'RDATE', 'RECURRENCE-ID'].some(name => field.has(name)) };
    rows.push(row);
    if (!row.excluded && !issues.length) {
      const list = clean.get(target) || [];
      list.push(components);
      clean.set(target, list);
    }
  }
  rows.sort((a, b) => a.timing.date.localeCompare(b.timing.date) || a.title.localeCompare(b.title));
  return { timezone, rows, duplicates, clean };
}

export function downloadsFor(clean) {
  const files = [];
  const used = new Set();
  for (const [group, list] of clean) {
    const base = (group.normalize('NFKD').replace(/[^a-z\d]+/gi, '-').replace(/^[-]+|[-]+$/g, '').toLowerCase().slice(0, 64) || 'calendar');
    let part = 1;
    let batch = [];
    let count = 0;
    const headerBytes = Buffer.byteLength(asCalendar([], group));
    let bytes = headerBytes;
    function save() {
      if (!count) return;
      let name = 'huddle-' + base + (part > 1 ? '-' + part : '') + '.ics';
      while (used.has(name)) name = 'huddle-' + base + '-' + (++part) + '.ics';
      used.add(name);
      files.push({ group, name, count, text: asCalendar(batch, group) });
      part++;
      batch = [];
      count = 0;
      bytes = headerBytes;
    }
    let components = 0;
    for (const event of list) {
      const eventSize = Buffer.byteLength(asCalendar(event, group)) - headerBytes;
      if (count && (bytes + eventSize > maximumBytes || components + event.length > maximumEvents)) { save(); components = 0; }
      batch.push(...event);
      count++;
      bytes += eventSize;
      components += event.length;
    }
    save();
  }
  return files;
}
