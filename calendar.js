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

export function toICalendar(entries, timezone) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Family Huddle//Calendar//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Family Huddle'];
  for (const item of entries) {
    lines.push('BEGIN:VEVENT', 'UID:' + item.id + '@family-huddle', 'DTSTAMP:' + timestamp(new Date(item.updatedAt)), 'SUMMARY:' + escapeText(item.title));
    if (item.notes) lines.push('DESCRIPTION:' + escapeText(item.notes));
    if (item.kind === 'event') {
      lines.push('DTSTART:' + timestamp(new Date(item.date + 'T' + item.time)), 'DTEND:' + timestamp(new Date(item.date + 'T' + item.endTime)));
    } else {
      lines.push('DTSTART;VALUE=DATE:' + compact(item.date), 'DTEND;VALUE=DATE:' + compact(addDays(item.endDate, 1)), 'TRANSP:TRANSPARENT');
    }
    if (item.recurrence) lines.push('RRULE:' + item.recurrence);
    lines.push('CATEGORIES:' + {event: 'Event', reminder: 'Reminder', holiday: 'Holiday', birthday: 'Birthday'}[item.kind], 'END:VEVENT');
  }
  lines.splice(5, 0, 'X-WR-TIMEZONE:' + timezone);
  return lines.concat('END:VCALENDAR', '').map(fold).join('\r\n');
}
