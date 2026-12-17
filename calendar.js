export function dateKey(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function addDays(key, days) {
  const date = new Date(key + 'T12:00:00');
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

export function validDate(key) {
  return typeof key === 'string' && /^[2-9]\d{3}-\d{2}-\d{2}$/.test(key) && dateKey(new Date(key + 'T12:00:00')) === key;
}

function escapeText(value) {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([;,])/g, '\\$1');
}

function fold(line) {
  let result = '';
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

function compact(date) {
  return date.replaceAll('-', '');
}

function timestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

const repeatFrequencies = {
  daily: ['DAILY', 1], weekly: ['WEEKLY', 1], fortnightly: ['WEEKLY', 2], monthly: ['MONTHLY', 1],
  quarterly: ['MONTHLY', 3], semiannual: ['MONTHLY', 6], annually: ['YEARLY', 1]
};
const weekdayNames = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export function calendarSeries(entries, includes) {
  const result = [];
  for (const entry of entries) {
    if (!entry.repeat) {
      if (includes(entry)) result.push(entry);
      continue;
    }
    const { repeat, exceptions = {} } = entry;
    if (includes(entry)) {
      const [frequency, interval] = repeatFrequencies[repeat.frequency];
      const rule = ['FREQ=' + frequency];
      if (interval > 1) rule.push('INTERVAL=' + interval);
      if (frequency === 'YEARLY') rule.push('BYMONTH=' + Number(entry.date.slice(5, 7)));
      if (['MONTHLY', 'YEARLY'].includes(frequency)) {
        const day = Number(entry.date.slice(8));
        if (repeat.pattern === 'weekday') {
          const ordinal = Math.ceil(day / 7);
          rule.push('BYDAY=' + (ordinal === 5 ? -1 : ordinal) + weekdayNames[new Date(entry.date).getUTCDay()]);
        } else if (day > 28) rule.push('BYMONTHDAY=' + day + ',-1', 'BYSETPOS=1');
      }
      if (repeat.count) rule.push('COUNT=' + repeat.count);
      if (repeat.until) rule.push('UNTIL=' + (entry.time ? timestamp(new Date(repeat.until + 'T' + entry.time)) : compact(repeat.until)));
      result.push({ ...entry, recurrence: rule.join(';'), excluded: Object.keys(exceptions), localTime: Boolean(entry.time) });
    }
    for (const [originalDate, value] of Object.entries(exceptions)) {
      if (value && includes(value)) result.push({ ...value, id: entry.id + '--' + originalDate });
    }
  }
  return result;
}

const timezones = new Map();
function timezoneLines(timezone) {
  if (timezones.has(timezone)) return timezones.get(timezone);
  const offsetText = offset => (offset < 0 ? '-' : '+') + String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0') + String(Math.abs(offset) % 60).padStart(2, '0');
  const getOffset = ms => -new Date(ms).getTimezoneOffset();
  const day = 86400000;
  const first = Date.UTC(1999, 0, 1);
  const last = Date.UTC(2101, 0, 1);
  const lines = ['BEGIN:VTIMEZONE', 'TZID:' + timezone];
  function transition(at, before, after) {
    const type = after > before ? 'DAYLIGHT' : 'STANDARD';
    const local = timestamp(new Date(at + before * 60000)).slice(0, -1);
    lines.push('BEGIN:' + type, 'DTSTART:' + local, 'TZOFFSETFROM:' + offsetText(before), 'TZOFFSETTO:' + offsetText(after), 'END:' + type);
  }
  let previous = getOffset(first);
  transition(first, previous, previous);
  for (let ms = first + day; ms < last; ms += day) {
    const next = getOffset(ms);
    if (next === previous) continue;
    let low = ms - day;
    let high = ms;
    while (high - low > 60000) {
      const middle = Math.floor((high + low) / 120000) * 60000;
      if (getOffset(middle) === previous) low = middle;
      else high = middle;
    }
    transition(high, previous, next);
    previous = next;
  }
  lines.push('END:VTIMEZONE');
  timezones.set(timezone, lines);
  return lines;
}

export function toICalendar(entries, timezone) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Family Huddle//Calendar//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Family Huddle'];
  if (entries.some(item => item.localTime)) lines.push(...timezoneLines(timezone));
  for (const item of entries) {
    lines.push('BEGIN:VEVENT', 'UID:' + item.id + '@family-huddle', 'DTSTAMP:' + timestamp(new Date(item.updatedAt)), 'SUMMARY:' + escapeText(item.title));
    if (item.notes) lines.push('DESCRIPTION:' + escapeText(item.notes));
    if (item.localTime) {
      const clock = value => value.replace(':', '') + '00';
      const tzid = ';TZID=' + timezone + ':';
      lines.push('DTSTART' + tzid + compact(item.date) + 'T' + clock(item.time), 'DTEND' + tzid + compact(item.date) + 'T' + clock(item.endTime));
      for (const date of item.excluded) lines.push('EXDATE' + tzid + compact(date) + 'T' + clock(item.time));
    } else if (item.kind === 'event' && item.time) {
      lines.push('DTSTART:' + timestamp(new Date(item.date + 'T' + item.time)), 'DTEND:' + timestamp(new Date(item.date + 'T' + item.endTime)));
    } else {
      lines.push('DTSTART;VALUE=DATE:' + compact(item.date), 'DTEND;VALUE=DATE:' + compact(addDays(item.endDate, 1)));
      if (item.kind !== 'event') lines.push('TRANSP:TRANSPARENT');
      for (const date of item.excluded || []) lines.push('EXDATE;VALUE=DATE:' + compact(date));
    }
    if (item.recurrence) lines.push('RRULE:' + item.recurrence);
    lines.push('CATEGORIES:' + {event: 'Event', reminder: 'Reminder', holiday: 'Holiday', birthday: 'Birthday'}[item.kind], 'END:VEVENT');
  }
  lines.splice(5, 0, 'X-WR-TIMEZONE:' + timezone);
  return lines.concat('END:VCALENDAR', '').map(fold).join('\r\n');
}
