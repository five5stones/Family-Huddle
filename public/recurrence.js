export const repeatOptions = {
  daily: 'Daily', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly',
  quarterly: 'Quarterly', semiannual: 'Every six months', annually: 'Annually'
};

const dayMs = 86_400_000;
const dayIntervals = { daily: 1, weekly: 7, fortnightly: 14 };
const monthIntervals = { monthly: 1, quarterly: 3, semiannual: 6, annually: 12 };
const dateString = date => date.toISOString().slice(0, 10);
const monthNumber = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const daysBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / dayMs;

export function occurrenceDate(start, rule, index) {
  if (dayIntervals[rule.frequency]) return dateString(new Date(Date.parse(start) + index * dayIntervals[rule.frequency] * dayMs));
  const month = monthNumber(start) + index * monthIntervals[rule.frequency];
  const year = Math.floor(month / 12);
  const number = month % 12;
  const lastDay = new Date(Date.UTC(year, number + 1, 0)).getUTCDate();
  const day = Number(start.slice(8));
  if (rule.pattern === 'weekday') {
    const weekday = new Date(start).getUTCDay();
    const first = new Date(Date.UTC(year, number, 1)).getUTCDay();
    const ordinal = Math.min(4, Math.floor((day - 1) / 7));
    const sameWeekday = 1 + (weekday - first + 7) % 7 + ordinal * 7;
    return dateString(new Date(Date.UTC(year, number, sameWeekday > lastDay ? sameWeekday - 7 : sameWeekday)));
  }
  return dateString(new Date(Date.UTC(year, number, Math.min(day, lastDay))));
}

function approximateIndex(start, rule, date) {
  const interval = dayIntervals[rule.frequency];
  return Math.max(0, Math.floor(interval ? daysBetween(start, date) / interval :
    (monthNumber(date) - monthNumber(start)) / monthIntervals[rule.frequency]));
}

export function recurrenceIndex(entry, date) {
  if (!entry.repeat || date < entry.date) return -1;
  const index = approximateIndex(entry.date, entry.repeat, date);
  if (entry.repeat.count && index >= entry.repeat.count || entry.repeat.until && date > entry.repeat.until) return -1;
  return occurrenceDate(entry.date, entry.repeat, index) === date ? index : -1;
}

export function expandEntries(entries, from, to) {
  const result = [];
  for (const entry of entries) {
    if (!entry.repeat) {
      if (entry.endDate >= from && entry.date <= to) result.push(entry);
      continue;
    }
    const { repeat, exceptions = {}, ...base } = entry;
    const seen = new Set();
    function add(date) {
      seen.add(date);
      const override = exceptions[date];
      if (override === null) return;
      const item = { ...base, date, endDate: date, ...override };
      if (item.date >= from && item.date <= to) result.push({
        ...item, id: entry.id + '--' + date, seriesId: entry.id, originalDate: date, repeat, updatedAt: entry.updatedAt
      });
    }
    const first = approximateIndex(entry.date, repeat, from);
    const last = approximateIndex(entry.date, repeat, to);
    for (let index = first; index <= last && (!repeat.count || index < repeat.count); index++) {
      const date = occurrenceDate(entry.date, repeat, index);
      if (date > to || repeat.until && date > repeat.until) break;
      if (date >= from) add(date);
    }
    for (const date of Object.keys(exceptions)) {
      if (!seen.has(date) && exceptions[date] && recurrenceIndex(entry, date) !== -1) add(date);
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
}
