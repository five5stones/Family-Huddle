import { createHash } from 'node:crypto';
import { addDays, validDate } from './calendar.js';

const weekdayNames = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const timedPattern = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/;
const formatters = new Map();
const aliases = new Map([['GMT Standard Time', 'Europe/London'], ['W. Europe Standard Time', 'Europe/Berlin'], ['Eastern Standard Time', 'America/New_York'], ['Pacific Standard Time', 'America/Los_Angeles']]);

function fail(message) {
  throw new Error(message);
}

function decode(value = '') {
  return value.replace(/\\([nN,;\\])/g, (_, character) => /n/i.test(character) ? '\n' : character);
}

function property(line) {
  const match = line.match(/^([\w-]+)((?:;(?:"[^"]*"|[^:"])*)?):(.*)$/);
  if (!match) return null;
  const parameters = Object.fromEntries([...match[2].matchAll(/;([\w-]+)=("[^"]*"|[^;]*)/g)]
    .map(([, key, value]) => [key.toUpperCase(), value.replace(/^"|"$/g, '')]));
  return { name: match[1].toUpperCase(), parameters, value: match[3] };
}

function components(text) {
  if (typeof text !== 'string' || !/^\s*BEGIN:VCALENDAR\s*$/im.test(text) || !/^END:VCALENDAR\s*$/im.test(text)) {
    fail('Choose a valid iCalendar (.ics) file.');
  }
  const lines = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const stack = [];
  const events = [];
  let calendarCount = 0;
  let event;
  for (const line of lines) {
    if (!line) continue;
    const mark = line.match(/^(BEGIN|END):([A-Z-]+)$/i);
    if (mark) {
      const component = mark[2].toUpperCase();
      if (mark[1].toUpperCase() === 'BEGIN') {
        stack.push(component);
        if (stack.length === 1) {
          if (component !== 'VCALENDAR') fail('The file contains an invalid calendar.');
          calendarCount++;
        }
        if (stack.length === 2 && component === 'VEVENT') event = new Map();
      } else {
        if (stack.pop() !== component) fail('The file contains an incomplete calendar.');
        if (stack.length === 1 && component === 'VEVENT') {
          events.push(event);
          if (events.length > 2000) fail('Import up to 2,000 events at a time.');
          event = undefined;
        }
      }
      continue;
    }
    if (event && stack.length === 2) {
      const field = property(line);
      if (field) {
        const previous = event.get(field.name) || [];
        previous.push(field);
        event.set(field.name, previous);
      }
    }
  }
  if (stack.length || !calendarCount) fail('The file contains an incomplete calendar.');
  return events;
}

function zonedParts(instant, zone) {
  if (!formatters.has(zone)) {
    if (formatters.size >= 32) formatters.clear();
    let formatter;
    try {
      formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    } catch { fail('This event uses an unsupported time zone.'); }
    formatters.set(zone, formatter);
  }
  const formatter = formatters.get(zone);
  const fields = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: fields.year + '-' + fields.month + '-' + fields.day, time: fields.hour + ':' + fields.minute,
    second: fields.second, zone: formatter.resolvedOptions().timeZone };
}

function parseMoment(field, householdZone) {
  const value = field?.value;
  if (/^\d{8}$/.test(value || '')) {
    const date = value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6, 8);
    if (!validDate(date)) fail('This event has an invalid date.');
    return { date, time: '', sourceDate: date, zone: '' };
  }
  const match = value?.match(timedPattern);
  if (!match) fail('This event has an invalid or missing start/end time.');
  const [, year, month, day, hour, minute, seconds = '00', utc] = match;
  const date = year + '-' + month + '-' + day;
  const time = hour + ':' + minute;
  if (!validDate(date) || Number(hour) > 23 || Number(minute) > 59 || Number(seconds) > 59) fail('This event has an invalid date or time.');
  const tzid = field.parameters.TZID;
  const source = utc ? 'UTC' : aliases.get(tzid) || tzid?.replace(/^\/freeassociation\.sourceforge\.net\/Tzfile\//i, '') || householdZone;
  const clock = date + 'T' + time + ':' + seconds;
  const wall = Date.parse(clock + 'Z');
  const zone = zonedParts(wall, source).zone;
  const offsets = new Set([-86400000, 0, 86400000].map(shift => {
    const sample = wall + shift;
    const local = zonedParts(sample, source);
    return Date.parse(local.date + 'T' + local.time + ':' + local.second + 'Z') - sample;
  }));
  const instant = [...offsets].map(offset => wall - offset).sort((a, b) => a - b).find(sample => {
    const local = zonedParts(sample, source);
    return local.date === date && local.time === time && local.second === seconds;
  });
  if (instant === undefined) fail('This event falls in a daylight saving time gap.');
  return { ...zonedParts(instant, householdZone), instant, sourceDate: date, sourceZone: zone };
}

function durationMilliseconds(text) {
  const match = text?.match(/^P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/i);
  if (!match || !match.slice(1).some(Boolean)) fail('This event has an unsupported duration.');
  const [weeks, days, hours, minutes, seconds] = match.slice(1).map(value => Number(value || 0));
  const result = ((weeks * 7 + days) * 86400 + hours * 3600 + minutes * 60 + seconds) * 1000;
  if (!Number.isSafeInteger(result) || result > 31536000000) fail('This event has an unsupported duration.');
  return result;
}

function readEvent(component, timezone) {
  const get = name => component.get(name)?.[0];
  const title = decode(get('SUMMARY')?.value).trim() || 'Untitled event';
  if (get('STATUS')?.value.toUpperCase() === 'CANCELLED') fail('Cancelled event.');
  const start = parseMoment(get('DTSTART'), timezone);
  let end;
  if (get('DTEND')) end = parseMoment(get('DTEND'), timezone);
  const duration = get('DURATION') ? durationMilliseconds(get('DURATION').value) : null;
  if (end && Boolean(start.time) !== Boolean(end.time)) fail('This event mixes dates and timed values.');
  const categories = (get('CATEGORIES')?.value || '').toLowerCase().split(',');
  const location = decode(get('LOCATION')?.value).trim();
  const notes = [decode(get('DESCRIPTION')?.value).trim(), location && 'Location: ' + location].filter(Boolean).join('\n').slice(0, 1000);
  const value = { title: title.slice(0, 100), kind: 'event', date: start.date, endDate: start.date, notes };
  if (!start.time) {
    const days = duration === null ? 1 : duration / 86400000;
    if (!end && (!Number.isInteger(days) || days < 1)) fail('This all-day event has an unsupported duration.');
    const endDate = end ? addDays(end.date, -1) : addDays(start.date, days - 1);
    if (!validDate(endDate) || endDate < start.date) fail('This event finishes before it starts.');
    value.endDate = endDate;
    value.kind = endDate > start.date || categories.includes('holiday') ? 'holiday' : categories.includes('reminder') ? 'reminder' : 'event';
    value.allDay = value.kind === 'event';
  } else {
    const implicit = !end && duration === null;
    end ||= zonedParts(start.instant + (duration ?? 30 * 60000), timezone);
    if (end.date !== start.date) fail('Timed events spanning midnight are currently skipped.');
    if (end.time <= start.time) fail('This event finishes before it starts or is shorter than one minute.');
    value.time = start.time;
    value.endTime = end.time;
    if (implicit) value.defaultDuration = true;
  }
  return { value, start };
}

function readRepeat(component, start, timezone) {
  const rule = component.get('RRULE')?.[0]?.value;
  if (component.has('RDATE') || component.has('EXRULE') || (component.get('RRULE')?.length || 0) > 1) {
    fail('This event uses a repeat pattern Family Huddle cannot import.');
  }
  if (!rule) return null;
  const repeat = Object.create(null);
  for (const part of rule.toUpperCase().split(';')) {
    const [key, value] = part.split('=');
    if (!value || key in repeat || !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS', 'WKST'].includes(key)) {
      fail('This event uses a repeat pattern Family Huddle cannot import.');
    }
    repeat[key] = value;
  }
  const intervals = {
    DAILY: { 1: 'daily' }, WEEKLY: { 1: 'weekly', 2: 'fortnightly' }, MONTHLY: { 1: 'monthly', 3: 'quarterly', 6: 'semiannual' }, YEARLY: { 1: 'annually' }
  };
  const frequency = intervals[repeat.FREQ]?.[repeat.INTERVAL || 1];
  if (!frequency) fail('This event uses an unsupported repeat interval.');
  const household = start.time ? zonedParts(start.instant, timezone).zone : '';
  if (start.time && start.sourceZone !== household) fail('Repeating timed events must use the household time zone.');
  const month = Number(start.sourceDate.slice(5, 7));
  const day = Number(start.sourceDate.slice(8));
  const weekday = weekdayNames[new Date(start.sourceDate).getUTCDay()];
  const ordinal = Math.ceil(day / 7);
  const calendarMonths = ['MONTHLY', 'YEARLY'].includes(repeat.FREQ);
  const weekdayPattern = calendarMonths && repeat.BYDAY === (ordinal === 5 ? -1 : ordinal) + weekday;
  const monthStep = { monthly: 1, quarterly: 3, semiannual: 6, annually: 12 }[frequency];
  const shortMonth = calendarMonths && Array.from({ length: 12 / monthStep }, (_, index) =>
    new Date(Date.UTC(2027, (month - 1 + index * monthStep) % 12 + 1, 0)).getUTCDate()).some(length => length < day);
  const monthEnd = repeat.BYMONTHDAY === day + ',-1' && repeat.BYSETPOS === '1';
  const leapBirthday = day === 29 && month === 2 && repeat.FREQ === 'YEARLY' && repeat.BYMONTHDAY === '-1';
  if (repeat.BYMONTH && (repeat.FREQ !== 'YEARLY' || repeat.BYMONTH !== String(month)) ||
      repeat.BYDAY && !weekdayPattern && !(repeat.FREQ === 'WEEKLY' && repeat.BYDAY === weekday) ||
      repeat.BYSETPOS && !monthEnd ||
      repeat.BYMONTHDAY && (!calendarMonths || weekdayPattern || !monthEnd && !leapBirthday && repeat.BYMONTHDAY !== String(day)) ||
      shortMonth && !weekdayPattern && !monthEnd && !leapBirthday ||
      repeat.COUNT && (!/^\d+$/.test(repeat.COUNT) || Number(repeat.COUNT) < 1 || Number(repeat.COUNT) > 10000) ||
      repeat.COUNT && repeat.UNTIL) {
    fail('This event uses a repeat pattern Family Huddle cannot import.');
  }
  const until = repeat.UNTIL ? parseMoment({ value: repeat.UNTIL, parameters: {} }, timezone).date : '';
  return { frequency, pattern: weekdayPattern ? 'weekday' : 'date', until, count: repeat.COUNT ? Number(repeat.COUNT) : null };
}

const keyFor = value => createHash('sha256').update(value).digest('hex');

export function parseCalendarImport(text, timezone) {
  const candidates = [];
  const skipped = [];
  const detached = [];
  for (const component of components(text)) {
    const get = name => component.get(name)?.[0];
    const rawUID = get('UID')?.value.trim();
    const title = decode(get('SUMMARY')?.value).trim().slice(0, 100) || 'Untitled event';
    try {
      if (get('RECURRENCE-ID')) {
        if (!rawUID || get('RECURRENCE-ID').parameters.RANGE) fail('This moved occurrence is not supported.');
        const original = parseMoment(get('RECURRENCE-ID'), timezone);
        const cancelled = get('STATUS')?.value.toUpperCase() === 'CANCELLED';
        detached.push({ key: keyFor(rawUID), title, original: original.date, value: cancelled ? null : readEvent(component, timezone).value });
        continue;
      }
      const { value, start } = readEvent(component, timezone);
      const repeat = readRepeat(component, start, timezone);
      if (repeat && value.kind === 'holiday') fail('Repeating multi-day and holiday-strip entries are currently skipped.');
      const exceptions = Object.create(null);
      for (const field of component.get('EXDATE') || []) {
        for (const date of field.value.split(',')) {
          if (repeat) exceptions[parseMoment({ ...field, value: date }, timezone).date] = null;
        }
      }
      const own = rawUID?.match(/^([a-f0-9-]{36})(?:--(\d{4}-\d{2}-\d{2}))?@family-huddle$/);
      candidates.push({ key: keyFor(rawUID || JSON.stringify([value.title, value.date, value.endDate, value.time, value.endTime])),
        sourceId: own?.[1], value, repeat, exceptions });
    } catch (error) {
      skipped.push({ title, reason: error.message });
    }
  }
  const groups = new Map(candidates.filter(item => item.repeat).map(item => [item.key, item]));
  for (const item of detached) {
    const parent = groups.get(item.key);
    if (parent) parent.exceptions[item.original] = item.value;
    else skipped.push({ title: item.title, reason: 'Moved occurrence without a supported series in this file.' });
  }
  return { candidates, skipped };
}
