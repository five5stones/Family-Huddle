import { normaliseColour, readableColour, suggestColour } from './colors.js';
import { birthdayOccurrence } from './birthdays.js';
import { setupLists } from './lists.js';
import { openBackups } from './backups.js';
import { expandEntries, repeatOptions } from './recurrence.js';

const $ = selector => document.querySelector(selector);
const kiosk = location.pathname === '/kiosk';
const planner = location.pathname === '/holidays';
const snapPage = location.pathname === '/snap';
const mealsPage = location.pathname === '/meals';
const listsPage = snapPage || mealsPage || location.pathname === '/lists';
const mobileLayout = matchMedia('(max-width: 760px)');
const mobile = () => mobileLayout.matches && !kiosk;
const addButton = $('#new');
const link = new URLSearchParams(location.search);
const pairing = location.hash.match(/^#widget-pair=([a-f0-9]{64})$/)?.[1];
if (pairing) history.replaceState(null, '', location.pathname + location.search);
let openedLink = false;
const addLabel = planner ? 'New holiday' : 'New entry';
const kinds = { event: 'Event', reminder: 'Reminder', holiday: 'Holiday strip' };
let listTools;
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
let calendar;
let session;
let selected;
let month;
let filter = '';
let accessKeys = [];
let noticeTimer;

document.body.classList.toggle('kiosk', kiosk);
if (planner || listsPage) {
  const current = document.querySelector('nav [aria-current]');
  current.classList.remove('active');
  current.removeAttribute('aria-current');
  const link = document.querySelector('.sidebar nav [href="' + (planner ? '/holidays' : snapPage ? '/snap' : mealsPage ? '/meals' : '/lists') + '"]');
  link.classList.add('active');
  link.setAttribute('aria-current', 'page');
  $('.topbar-title > span:last-child').textContent = planner ? 'Holiday planner' : snapPage ? 'Huddle Snap' : mealsPage ? 'Meal plan' : 'Family lists';
  $('.mobile-nav [aria-current]').removeAttribute('aria-current');
  if (snapPage) $('.mobile-menu-links [href="/snap"]').setAttribute('aria-current','page');
  if (listsPage && !mealsPage && !snapPage) $('.mobile-nav [href="/lists"]').setAttribute('aria-current', 'page');
  $('.calendar-layout').hidden = true;
}
if (listsPage) {
  $('#app').classList.add('lists-page');
  $('.month-toolbar').hidden = true;
  $('#lists-view').hidden = false;
  addButton.hidden = true;
  $('#mobile-add').hidden = true;
}
if (planner) {
  $('#prev').setAttribute('aria-label', 'Previous year');
  $('#next').setAttribute('aria-label', 'Next year');
  $('#today').textContent = 'This year';
  $('#planner').hidden = false;
  $('#holiday-board').addEventListener('plansaved',()=>refresh());
  $('#holiday-board').addEventListener('planyear',e=>{month=e.detail+'-01-01';selected=month;render()});
  $('#holiday-board').addEventListener('planfilter',e=>{filter=e.detail;render()});
  $('.calendar-layout').hidden = true;
}

function html(value = '') {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function dateObject(key) {
  return new Date(key + 'T12:00:00');
}

function dateKey(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function offset(key, days) {
  const date = dateObject(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

function formatDate(key, options) {
  return dateObject(key).toLocaleDateString('en-GB', options);
}

function monthOf(key) {
  return key.slice(0, 7) + '-01';
}

function member(id) {
  return calendar.members.find(person => person.id === id) || calendar.members[0];
}

function initials(person) {
  return person.id === 'family' ? 'F' : person.name.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
}

function personStyle(colour) {
  const visual = readableColour(colour);
  return '--person:' + visual.colour + ';--person-ink:' + visual.ink + ';--person-accent:' + visual.accent;
}

function avatars(item) {
  return '<span class="avatars">' + item.people.map(id => {
    const person = member(id);
    return '<span class="avatar small" style="' + personStyle(person.color) + '" title="' + html(person.name) + '" aria-label="' + html(person.name) + '">' + html(initials(person)) + '</span>';
  }).join('') + '</span>';
}

function filteredEntries() {
  const year = Number(month.slice(0, 4));
  const occurrences = (calendar.birthdays || []).flatMap(birthday => [year - 1, year, year + 1].map(value => birthdayOccurrence(birthday, value)).filter(Boolean));
  const from = planner ? year + '-01-01' : offset(month, -6);
  const to = planner ? year + '-12-31' : offset(month, 41);
  return expandEntries(calendar.entries, from, to).concat(occurrences).filter(item => !filter || item.people.includes(filter) || (filter !== 'family' && item.people.includes('family')));
}

function openCalendarItem(id) {
  const item = filteredEntries().find(entry => entry.id === id);
  if (item?.birthdayId) location.href = '/lists?view=birthdays&id=' + encodeURIComponent(item.birthdayId);
  else if (item) openEntry(item);
}

function toast(message) {
  const notice = $('#notice');
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4200);
}

async function api(path, method = 'GET', body) {
  const result = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await result.json();
  if (!result.ok) throw new Error(data.error);
  return data;
}

function renderMembers() {
  const focused = document.activeElement?.dataset.filter;
  $('#members').innerHTML = [
    '<button class="member" data-filter="" aria-pressed="' + !filter + '"><span class="avatar all-avatar" aria-hidden="true">◉</span><span>Everyone</span></button>',
    ...calendar.members.map(person => '<button class="member" data-filter="' + person.id + '" aria-pressed="' + (filter === person.id) + '"><span class="avatar" style="' + personStyle(person.color) + '" aria-hidden="true">' + html(initials(person)) + '</span><span>' + html(person.name) + '</span></button>')
  ].join('');
  if (focused !== undefined) [...$('#members').children].find(button => button.dataset.filter === focused)?.focus();
}

function holidayLanes(days, holidays) {
  const lanes = [];
  for (const item of holidays) {
    const start = days.findIndex(day => day >= item.date);
    const end = days.findLastIndex(day => day <= item.endDate);
    if (start === -1 || end < start) continue;
    let lane = lanes.find(row => row.at(-1).end < start);
    if (!lane) { lane = []; lanes.push(lane); }
    lane.push({ item, start, end });
  }
  return lanes;
}

function eventChip(item, day) {
  const tag = kiosk ? 'span' : 'button';
  const details = item.kind === 'event' && item.time ? '<span class="chip-time">' + item.time + '</span>' : '';
  const icon = item.kind === 'birthday' ? '<i class="birthday-mark" aria-hidden="true">✦</i>' : item.kind === 'reminder' ? '<i class="task-mark" aria-hidden="true">' + (item.completed ? '✓' : '') + '</i>' : '<i class="entry-dot" aria-hidden="true"></i>';
  return '<' + tag + ' class="entry-chip ' + item.kind + (item.completed ? ' completed' : '') + '" ' +
    (kiosk ? '' : 'data-entry="' + item.id + '" data-day="' + day + '" ') + 'style="' + personStyle(member(item.people[0]).color) + '" title="' + html(item.title) + '">' +
    icon + details + '<span class="chip-title">' + html(item.title) + '</span>' + avatars(item) + '</' + tag + '>';
}

function renderCalendar(items) {
  const shift = (dateObject(month).getDay() + 6) % 7;
  const beginning = offset(month, -shift);
  const last = dateObject(month);
  last.setMonth(last.getMonth() + 1, 0);
  const rowCount = Math.ceil((shift + last.getDate()) / 7);
  const weeks = [];

  for (let row = 0; row < rowCount; row++) {
    const days = Array.from({ length: 7 }, (_, column) => offset(beginning, row * 7 + column));
    const lanes = holidayLanes(days, items.filter(item => item.kind === 'holiday'));
    const backgrounds = days.map(day => '<div class="day-background' + (monthOf(day) !== month ? ' outside' : '') + (day === selected ? ' selected' : '') + '" aria-hidden="true"' +
      (mobile() ? ' data-day="' + day + '"' : '') + '></div>').join('');
    const dates = days.map((day, index) => {
      const full = formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' });
      const tag = kiosk ? 'span' : 'button';
      return '<' + tag + ' class="day-number' + (day === calendar.today ? ' current' : '') + (monthOf(day) !== month ? ' outside' : '') + '" style="grid-column:' + (index + 1) + '" ' +
        (kiosk ? '' : 'data-day="' + day + '" aria-pressed="' + (day === selected) + '" aria-label="' + html(full) + '"') + '>' + Number(day.slice(-2)) + '</' + tag + '>';
    }).join('');
    const strips = lanes.flatMap((lane, rowIndex) => lane.map(({ item, start, end }) => {
      const tag = kiosk ? 'span' : 'button';
      return '<' + tag + ' class="holiday-strip" style="grid-column:' + (start + 1) + '/' + (end + 2) + ';grid-row:' + (rowIndex + 2) + ';' + personStyle(member(item.people[0]).color) + '" ' +
        (kiosk ? '' : 'data-entry="' + item.id + '" data-day="' + days[start] + '" ') + 'title="' + html(item.title) + '"><span aria-hidden="true">⚑</span><span class="strip-title">' + html(item.title) + '</span>' + avatars(item) + '</' + tag + '>';
    })).join('');
    const dayItems = days.map((day, column) => {
      const current = items.filter(item => item.kind !== 'holiday' && item.date === day);
      const shown = current.slice(0, mobile() ? 4 : 3);
      const more = current.length - shown.length;
      return '<div class="day-items" style="grid-row:' + (lanes.length + 2) + ';grid-column:' + (column + 1) + '">' + shown.map(item => eventChip(item, day)).join('') +
        (more ? (kiosk ? '<span class="more">+' + more + ' more</span>' : '<button class="more" data-day="' + day + '">+' + more + ' more</button>') : '') + '</div>';
    }).join('');
    weeks.push('<div class="week" data-week-start="' + days[0] + '"><div class="week-backgrounds">' + backgrounds + '</div><div class="week-content">' + dates + strips + dayItems + '</div></div>');
  }
  const focusDay = document.activeElement?.classList.contains('day-number') ? document.activeElement.dataset.day : undefined;
  $('#calendar').innerHTML = '<div class="weekdays">' + weekdays.map(day => '<span>' + day + '</span>').join('') + '</div>' + weeks.join('');
  if (focusDay) $('#calendar').querySelector('.day-number[data-day="' + focusDay + '"]')?.focus();
}

function renderAgenda(items) {
  const dayItems = items.filter(item => item.date <= selected && item.endDate >= selected)
    .sort((a, b) => ['holiday', 'birthday', 'event', 'reminder'].indexOf(a.kind) - ['holiday', 'birthday', 'event', 'reminder'].indexOf(b.kind));
  const options = { day: 'numeric', month: 'long' };
  $('#agenda').innerHTML = '<div class="agenda-header"><div><p class="eyebrow">' + (selected === calendar.today ? 'Today' : html(formatDate(selected, { weekday: 'long' }))) +
    '</p><h2 id="agenda-title">' + html(formatDate(selected, options)) + '</h2></div>' +
    '<button type="button" class="icon-button agenda-dismiss" data-close aria-label="Close day agenda">×</button></div><div class="agenda-body">' +
    (dayItems.length ? dayItems.map(item => {
      const dateRange = formatDate(item.date, options) + (item.endDate === item.date ? '' : ' – ' + formatDate(item.endDate, options));
      const subtitle = item.kind === 'birthday' ? item.notes || 'Annual birthday reminder' : item.kind === 'event' ? item.time ? item.time + ' – ' + item.endTime : 'All day' : item.kind === 'holiday' ? 'Holiday · ' + dateRange : item.completed ? 'Completed' : item.date === calendar.today ? 'Due today' : 'Due ' + formatDate(item.date, options);
      return '<article class="agenda-item ' + item.kind + '" style="' + personStyle(member(item.people[0]).color) + '">' +
        '<div class="agenda-item-top"><button class="agenda-entry" data-entry="' + item.id + '"><strong>' + html(item.title) + '</strong><small>' + html(subtitle) + '</small></button>' + avatars(item) + '</div>' +
        (item.kind === 'reminder' ? '<label class="done-control"><input type="checkbox" data-complete="' + item.id + '"' + (item.completed ? ' checked' : '') + '> Mark done</label>' : '') + '</article>';
    }).join('') : '<p class="empty-agenda">Nothing on the calendar for this day.</p>') +
    '</div><button id="add-day" class="agenda-add"><span aria-hidden="true">＋</span> Add to this day</button>';
}

function renderPlanner(holidays) {
  const year = month.slice(0, 4);
  const months = Array.from({ length: 12 }, (_, index) => {
    const start = year + '-' + String(index + 1).padStart(2, '0') + '-01';
    const first = offset(start, -((dateObject(start).getDay() + 6) % 7));
    const end = dateObject(start);
    end.setMonth(end.getMonth() + 1, 0);
    const last = dateKey(end);
    const weeks = [];
    for (let week = first; week <= last; week = offset(week, 7)) {
      const days = Array.from({ length: 7 }, (_, index) => offset(week, index));
      const inMonth = day => monthOf(day) === start;
      const earliest = days.find(inMonth);
      const latest = days.findLast(inMonth);
      const visible = holidays.filter(item => item.date <= latest && item.endDate >= earliest);
      const clipped = visible.map(item => ({ ...item, date: item.date < earliest ? earliest : item.date, endDate: item.endDate > latest ? latest : item.endDate }));
      const lanes = holidayLanes(days, clipped);
      const dayButtons = days.map((day, index) => !inMonth(day) ? '<span></span>' :
        '<button class="planner-day' + (day === calendar.today ? ' current' : '') + '" style="grid-column:' + (index + 1) + '" data-plan-day="' + day + '" aria-label="' + html(formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' })) + '">' + Number(day.slice(-2)) + '</button>').join('');
      const strips = lanes.flatMap((lane, index) => lane.map(({ item, start, end }) =>
        '<div class="planner-strip" style="' + personStyle(member(item.people[0]).color) + ';grid-column:' + (start + 1) + '/' + (end + 2) + ';grid-row:' + (index + 2) + '">' +
        '<span class="drag-handle" data-drag="' + item.id + '" data-anchor="' + days[start] + '" aria-hidden="true" title="Drag to move">⠿</span>' +
        '<button type="button" data-holiday="' + item.id + '" title="' + html(item.title) + '">' + html(item.title) + '</button></div>')).join('');
      weeks.push('<div class="planner-week" data-week="' + week + '" data-month="' + start + '">' + dayButtons + strips + '</div>');
    }
    return '<article class="planner-month"><h2>' + html(formatDate(start, { month: 'long' })) + '</h2><div class="planner-weekdays">' +
      weekdays.map(day => '<span>' + day.slice(0, 1) + '</span>').join('') + '</div>' + weeks.join('') + '</article>';
  });
  $('#year-grid').innerHTML = months.join('');
}

function render() {
  renderMembers();
  if (listsPage) return;
  $('#month-title').textContent = planner ? month.slice(0, 4) : formatDate(month, { month: 'long', year: 'numeric' });
  $('#month-caption').textContent = planner ? 'Year view' : kiosk ? 'Family wall calendar' : 'Month view';
  const items = filteredEntries();
  if (planner) {
    $('#holiday-board').sync?.(Number(month.slice(0,4)),filter);
    renderPlanner(items.filter(item => item.kind === 'holiday' && item.category!=='other'));
  }
  else {
    const next=$('#holiday-next');
    next.textContent=window.holidayCountdown?.(calendar.entries,calendar.today)||'';
    next.hidden=!next.textContent;
    renderCalendar(items);
    if (!kiosk) renderAgenda(items);
  }
}

async function refresh() {
  const previousToday = calendar?.today;
  calendar = await api('/api/calendar');
  if (!month || (kiosk && previousToday !== calendar.today)) {
    selected = calendar.today;
    month = monthOf(selected);
  }
  render();
  if(planner)$('#holiday-board').reload?.();
}

function changeMonth(direction) {
  const date = dateObject(month);
  date.setMonth(date.getMonth() + direction * (planner ? 12 : 1));
  const next = dateKey(date);
  if (!/^[2-9]\d{3}-/.test(next)) return;
  month = next;
  selected = monthOf(calendar.today) === month ? calendar.today : month;
  render();
}

function closeButton() {
  return '<button type="button" data-close class="icon-button close" aria-label="Close">×</button>';
}

function entryURL(item) {
  return item.seriesId ? '/api/series/' + item.seriesId + '/' + item.originalDate : '/api/entries/' + item.id;
}

function openEntry(item, initialKind) {
  const dialog = $('#entry-dialog');
  const editing = Boolean(item);
  const value = item || { kind: initialKind || (planner ? 'holiday' : 'event'), title: '', date: selected, endDate: selected, time: '09:00', endTime: '10:00', people: [filter || 'family'], notes: '' };
  const rule = value.repeat || {};
  const scopeOptions = '<label>Apply to<select name="scope"><option value="one">This occurrence</option><option value="future">This and following</option><option value="all">Entire series</option></select></label>';
  const repeats = '<label>Repeat<select name="frequency"><option value="">None</option>' +
    Object.entries(repeatOptions).map(([key, name]) => '<option value="' + key + '"' + (rule.frequency === key ? ' selected' : '') + '>' + name + '</option>').join('') + '</select></label>' +
    '<label data-repeat-pattern>Repeat by<select name="pattern"><option value="date">Day of the month</option><option value="weekday"' + (rule.pattern === 'weekday' ? ' selected' : '') + '>Weekday in the month</option></select></label>' +
    '<label data-repeat-end>Ends<select name="repeatEnd"><option value="">Never</option><option value="until"' + (rule.until ? ' selected' : '') + '>On a date</option><option value="count"' + (rule.count ? ' selected' : '') + '>After a number of occurrences</option></select></label>' +
    '<label data-repeat-until>Repeat until<input name="until" type="date" value="' + html(rule.until) + '"></label>' +
    '<label data-repeat-count>Occurrences<input name="count" type="number" min="1" max="10000" value="' + html(rule.count ?? '') + '"></label>';
  dialog.innerHTML = '<div class="dialog-head"><h2>' + (planner ? editing ? 'Edit holiday' : 'New holiday' : editing ? 'Edit entry' : 'New entry') + '</h2>' + closeButton() + '</div>' +
    '<form id="entry-form"><fieldset class="segmented"' + (planner ? ' hidden' : '') + '><legend>Entry type</legend>' +
    Object.entries(kinds).map(([kind, label]) => '<label><input type="radio" name="kind" value="' + kind + '"' + (kind === value.kind ? ' checked' : '') + '><span>' + label + '</span></label>').join('') +
    '</fieldset><label>Title<input name="title" required maxlength="100" value="' + html(value.title) + '"></label>' +
    '<div class="form-row"><label>Date<input name="date" type="date" required value="' + value.date + '"></label><label data-kind="holiday">Last day<input name="endDate" type="date" value="' + value.endDate + '"></label></div>' +
    '<label data-kind="holiday">Category<select name="category">'+Object.entries(window.holidayLabels).map(([id,name])=>'<option value="'+id+'"'+((value.category||'family')===id?' selected':'')+'>'+name+'</option>').join('')+'</select></label>'+
    '<div class="duration-options" data-kind="holiday"><button type="button" class="secondary" data-duration="7">1 week</button><button type="button" class="secondary" data-duration="14">2 weeks</button></div>' +
    '<label class="done-control" data-all-day><input name="allDay" type="checkbox"' + (value.allDay ? ' checked' : '') + '> All day</label>' +
    '<div class="form-row" data-event-time><label>Starts<input name="time" type="time" value="' + (value.time || '09:00') + '"></label><label>Ends<input name="endTime" type="time" value="' + (value.endTime || '10:00') + '"></label></div>' +
    (value.seriesId ? scopeOptions : '') + '<div class="form-row" data-repeat-fields>' + repeats + '</div>' +
    '<fieldset class="people-field"><legend>Who is it for?</legend><div>' +
    calendar.members.map(person => '<label><input type="checkbox" name="people" value="' + person.id + '"' + (value.people.includes(person.id) ? ' checked' : '') + '><span style="' + personStyle(person.color) + '"><i class="entry-dot"></i>' + html(person.name) + '</span></label>').join('') +
    '</div></fieldset><label>Notes <span class="optional">optional</span><textarea name="notes" maxlength="1000" rows="2">' + html(value.notes) + '</textarea></label>' +
    '<p class="error" role="alert"></p><div class="dialog-actions">' + (editing ? '<button type="button" id="delete-entry" class="danger">Delete</button>' : '') +
    '<button type="button" data-close class="secondary cancel">Cancel</button><button class="primary">Save entry</button></div></form>';
  const form = $('#entry-form');
  function syncKind() {
    const kind = form.elements.kind.value;
    form.querySelectorAll('[data-kind]').forEach(section => {
      section.hidden = section.dataset.kind !== kind;
      section.querySelectorAll('input').forEach(input => { input.required = !section.hidden; input.disabled = section.hidden; });
    });
    const allDay = kind === 'event' && form.elements.allDay.checked;
    form.querySelector('[data-all-day]').hidden = kind !== 'event';
    const timing = form.querySelector('[data-event-time]');
    timing.hidden = kind !== 'event' || allDay;
    timing.querySelectorAll('input').forEach(input => { input.disabled = timing.hidden; input.required = !timing.hidden; });
    const standalone = kind === 'holiday' || form.elements.scope?.value === 'one';
    const frequency = form.elements.frequency.value;
    const end = form.elements.repeatEnd.value;
    form.querySelector('[data-repeat-fields]').hidden = standalone;
    for (const [selector, visible] of [
      ['pattern', ['monthly', 'quarterly', 'semiannual', 'annually'].includes(frequency)],
      ['end', Boolean(frequency)], ['until', Boolean(frequency) && end === 'until'], ['count', Boolean(frequency) && end === 'count']
    ]) {
      const field = form.querySelector('[data-repeat-' + selector + ']');
      field.hidden = !visible;
      const input = field.querySelector('input');
      if (input) { input.required = visible && !standalone; input.disabled = input.required === false; }
    }
    form.elements.endDate.min = form.elements.date.value;
    if (form.elements.endDate.value < form.elements.date.value) form.elements.endDate.value = form.elements.date.value;
  }
  form.querySelectorAll('[data-duration]').forEach(button => button.addEventListener('click', () => {
    if (form.elements.date.value) form.elements.endDate.value = offset(form.elements.date.value, Number(button.dataset.duration) - 1);
    else form.elements.date.focus();
  }));
  form.addEventListener('change', event => {
    syncKind();
    const input = event.target;
    if (input.name === 'people' && input.checked) {
      for (const other of form.querySelectorAll('[name="people"]')) {
        if (other !== input && (input.value === 'family' || other.value === 'family')) other.checked = false;
      }
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = new FormData(form);
    const repeat = data.get('frequency') && data.get('kind') !== 'holiday' ? {
      frequency: data.get('frequency'), pattern: data.get('pattern'),
      until: data.get('repeatEnd') === 'until' ? data.get('until') : '',
      count: data.get('repeatEnd') === 'count' && data.get('count') ? Number(data.get('count')) : null
    } : null;
    const payload = { ...Object.fromEntries(data), repeat, allDay: data.has('allDay'), people: data.getAll('people'), completed: value.completed, updatedAt: value.updatedAt };
    await dialogAction(form, async () => {
      const saved = await api(editing ? entryURL(value) : '/api/entries', editing ? 'PUT' : 'POST', payload);
      selected = payload.scope === 'all' && payload.repeat ? payload.date : saved.date;
      month = monthOf(selected);
      if (filter && !saved.people.includes(filter) && !(filter !== 'family' && saved.people.includes('family'))) filter = '';
      dialog.close();
      await refresh();
      toast(editing ? 'Entry updated' : 'Entry added');
    });
  });
  $('#delete-entry')?.addEventListener('click', async () => {
    const scope = form.elements.scope?.value;
    if (!window.confirm(scope === 'all' ? 'Delete the entire series?' : scope === 'future' ? 'Delete this and following occurrences?' : 'Delete this entry?')) return;
    await dialogAction(form, async () => {
      await api(entryURL(value), 'DELETE', scope ? { scope, updatedAt: value.updatedAt } : undefined);
      dialog.close();
      await refresh();
      toast('Entry deleted');
    });
  });
  syncKind();
  dialog.showModal();
  form.elements.title.focus();
}

async function dialogAction(form, action) {
  const error = form.querySelector('.error');
  const submit = form.querySelector('button:not([type]), button[type="submit"]');
  error.textContent = '';
  if (submit) submit.disabled = true;
  try { await action(); } catch (failure) { error.textContent = failure.message; if (!form.closest('dialog')?.open) toast(failure.message); }
  finally { if (submit) submit.disabled = false; }
}

function renderFamily(person) {
  const dialog = $('#family-dialog');
  const used = new Set(calendar.members.filter(item => item.id !== person?.id).map(item => item.color));
  const colour = person?.color || suggestColour(used);
  dialog.innerHTML = '<div class="dialog-head"><h2>Family members</h2>' + closeButton() + '</div>' +
    '<div class="manage-members">' + calendar.members.map(item => '<button type="button" class="manage-member" data-member="' + item.id + '"><span class="avatar" style="' + personStyle(item.color) + '">' + html(initials(item)) + '</span>' + html(item.name) + '<span>Edit</span></button>').join('') + '</div>' +
    '<form id="member-form"><h3>' + (person ? 'Edit member' : 'Add a member') + '</h3><label>Name<input name="name" required maxlength="28" value="' + html(person?.name) + '"></label>' +
    '<div class="member-colour"><label>Colour<input name="color" type="color" value="' + colour + '"></label>' +
    '<label>Hex code<input name="hex" type="text" required pattern="#?[0-9a-fA-F]{6}" maxlength="7" autocomplete="off" spellcheck="false" value="' + colour.toUpperCase() + '"></label>' +
    '<output class="avatar colour-preview" aria-label="Initials preview" style="' + personStyle(colour) + '">' + (person ? html(initials(person)) : 'Aa') + '</output></div>' +
    '<p class="error" role="alert"></p><div class="dialog-actions">' + (person ? '<button type="button" class="secondary cancel" id="cancel-member">Cancel edit</button>' : '') + '<button class="primary">' + (person ? 'Save member' : 'Add member') + '</button></div></form>' +
    (person && person.id !== 'family' ? '<div class="account-section"><button type="button" id="manage-login" class="secondary">Manage login</button></div>' : '');

  $('#manage-login')?.addEventListener('click', () => openMemberLogin(person));
  dialog.querySelectorAll('[data-member]').forEach(button => button.addEventListener('click', () => renderFamily(member(button.dataset.member))));
  $('#cancel-member')?.addEventListener('click', () => renderFamily());

  const form = $('#member-form');
  const picker = form.elements.color;
  const hex = form.elements.hex;
  const preview = form.querySelector('.colour-preview');
  function syncFromPicker() {
    hex.value = picker.value.toUpperCase();
    preview.style.cssText = personStyle(picker.value);
  }
  function syncFromHex() {
    const value = normaliseColour(hex.value.startsWith('#') ? hex.value : '#' + hex.value);
    if (!value) return;
    picker.value = value;
    preview.style.cssText = personStyle(value);
  }
  form.elements.name.addEventListener('input', () => {
    const name = form.elements.name.value.trim();
    preview.textContent = name ? initials({ id: person?.id, name }) : 'Aa';
  });
  picker.addEventListener('input', syncFromPicker);
  picker.addEventListener('change', syncFromPicker);
  hex.addEventListener('input', syncFromHex);
  form.onsubmit = async event => {
    event.preventDefault();
    syncFromHex();
    await dialogAction(form, async () => {
      await api('/api/members', person ? 'PUT' : 'POST', { name: form.elements.name.value, color: picker.value, id: person?.id });
      await refresh();
      renderFamily();
      toast('Family members updated');
    });
  };
}

async function openMemberLogin(person) {
  if (session.demo) {
    toast('Individual logins are available on a password-protected installation.');
    return;
  }
  const dialog = $('#member-login-dialog');
  const endpoint = '/api/members/' + person.id + '/login';
  try {
    const account = await api(endpoint);
    dialog.innerHTML = '<div class="dialog-head"><h2>Login for ' + html(person.name) + '</h2>' + closeButton() + '</div>' +
      '<form><label>Username<input name="username" required minlength="3" maxlength="32" autocomplete="off" autocapitalize="none" value="' + html(account?.username) + '"></label>' +
      '<label>' + (account ? 'New password' : 'Password') + '<input type="password" name="password" required minlength="12" maxlength="256" autocomplete="new-password"></label>' +
      '<p class="help">Set a password of at least 12 characters. Share the login details directly with ' + html(person.name) + '.</p><p class="error" role="alert"></p>' +
      '<div class="dialog-actions">' + (account ? '<button type="button" class="danger" id="remove-login">Remove login</button>' : '') +
      '<button class="primary">' + (account ? 'Reset login' : 'Create login') + '</button></div></form>';
    const form = dialog.querySelector('form');
    form.onsubmit = event => {
      event.preventDefault();
      return dialogAction(form, async () => {
        await api(endpoint, 'PUT', Object.fromEntries(new FormData(form)));
        form.reset();
        dialog.close();
        toast(account ? 'Login reset. Previous sessions ended.' : 'Login created.');
      });
    };
    $('#remove-login')?.addEventListener('click', () => {
      if (!confirm('Remove this login, end its sessions, and clear its two-factor setup?')) return;
      dialogAction(form, async () => {
        await api(endpoint, 'DELETE');
        dialog.close();
        toast('Login removed');
      });
    });
    dialog.showModal();
  } catch (error) { toast(error.message); }
}

function renderSecurity(enabled, setup, recoveryCodes) {
  const dialog = $('#security-dialog');
  const passwordField = '<label>Password<input type="password" name="password" required autocomplete="current-password"></label>';
  const codeField = '<label>' + (enabled ? 'Authenticator or recovery code' : 'Six-digit authenticator code') +
    '<input name="code" required autocomplete="one-time-code" maxlength="' + (enabled ? '32' : '6') + '"' + (enabled ? '' : ' inputmode="numeric"') + '></label>';
  dialog.innerHTML = '<div class="dialog-head"><h2>Account security</h2>' + closeButton() + '</div>' +
    '<p class="account-identity">Signed in as <strong>' + html(session.user.username) + '</strong></p>' +
    (recoveryCodes ? '<section><h3>Save your recovery codes</h3><p class="help">Each code can be used once in place of an authenticator code. These codes are shown once.</p>' +
      '<pre class="recovery-list">' + recoveryCodes.map(html).join('\n') + '</pre><button type="button" id="copy-recovery" class="secondary">Copy recovery codes</button></section>' :
      '<form id="two-factor-form"><h3>' + (enabled ? 'Two-factor authentication is on' : 'Set up two-factor authentication') + '</h3>' +
      (setup ? '<p class="help">Add a time-based account in your authenticator app. Use the account name Family Huddle and this setup key.</p>' +
        '<label>Setup key<input id="totp-key" readonly value="' + html(setup.secret) + '"></label>' +
        '<div><button type="button" id="copy-setup" class="secondary">Copy setup key</button> <a class="secondary" href="' + html(setup.uri) + '">Open authenticator</a></div>' + codeField :
        passwordField + (enabled ? codeField : '<p class="help">Use an authenticator app for a second check when you sign in.</p>')) +
      '<p class="error" role="alert"></p><div class="dialog-actions"><button class="' + (enabled ? 'danger' : 'primary') + '">' +
      (enabled ? 'Turn off two-factor authentication' : setup ? 'Confirm setup' : 'Continue setup') + '</button></div></form>');
  const form = $('#two-factor-form');
  if (form) form.onsubmit = event => {
    event.preventDefault();
    return dialogAction(form, async () => {
      const data = Object.fromEntries(new FormData(form));
      if (enabled) {
        await api('/session/two-factor', 'DELETE', data);
        renderSecurity(false);
        toast('Two-factor authentication turned off');
      } else if (setup) {
        const result = await api('/session/two-factor/enable', 'POST', data);
        renderSecurity(true, null, result.recoveryCodes);
        $('#copy-recovery').focus();
      } else {
        const settings = await api('/session/two-factor/setup', 'POST', data);
        renderSecurity(false, settings);
        $('#totp-key').focus();
      }
    });
  };
  $('#copy-setup')?.addEventListener('click', async () => {
    const field = $('#totp-key');
    field.select();
    try { await navigator.clipboard.writeText(field.value); toast('Setup key copied'); }
    catch { toast('Select and copy the setup key.'); }
  });
  $('#copy-recovery')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(recoveryCodes.join('\n')); toast('Recovery codes copied'); }
    catch { toast('Select and copy the recovery codes.'); }
  });
}

async function linkWall(dialog) {
 const section=document.createElement('section')
 section.innerHTML='<h3>Link Huddle Wall</h3><p class="help">Only approve a display in front of you. Anyone using it can see and edit your shared calendar and lists. It cannot manage accounts.</p><label>Scan the QR code with a photo<input type="file" accept="image/*" capture="environment"></label><label>Or enter the 8-digit wall code<input inputmode="numeric" maxlength="9" placeholder="0000 0000" autocomplete="off"></label><button type="button">Approve wall</button><p role="status"></p><div></div>'
 dialog.querySelector('.account-identity').after(section)
 const [file,field]=section.querySelectorAll('input')
 const status=section.querySelector('p[role]'),button=section.querySelector('button')
 let scanned=''
 field.oninput=()=>{scanned='';status.textContent=''}
 file.onchange=async()=>{
  const image=file.files[0]
  if(!image)return
  scanned='';field.value='';status.textContent='Reading QR…'
  try{
   if(!window.jsQR)await new Promise((ok,fail)=>{
    const script=document.createElement('script');script.src='/jsQR.js';script.onload=ok;script.onerror=fail;document.head.append(script)
   })
   const bitmap=await createImageBitmap(image)
   const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height))
   const canvas=document.createElement('canvas')
   canvas.width=bitmap.width*scale;canvas.height=bitmap.height*scale
   const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close()
   const pixels=ctx.getImageData(0,0,canvas.width,canvas.height)
   const match=window.jsQR(pixels.data,canvas.width,canvas.height)?.data.match(/^huddle-wall:([a-f0-9]{64}):(\d{8})$/)
   if(!match)throw Error()
   scanned=match[1];status.textContent='Check that '+match[2]+' matches the wall, then tap Approve wall.'
  }catch{status.textContent='Could not read the photo. Try another photo or enter the code.'}
  finally{file.value=''}
 }
 button.onclick=async()=>{
  const code=scanned||field.value.replace(/\s/g,'')
  if(!scanned&&!/^\d{8}$/.test(code)){status.textContent='Scan the wall or enter all eight digits.';return}
  button.disabled=true
  try{
   await api('/api/wall/approve','POST',{code})
   scanned='';field.value='';status.textContent='Approved. Look at the wall. Reopen Security to manage linked displays.'
  }catch(e){status.textContent=e.message}
  finally{button.disabled=false}
 }
 try{
  const devices=await api('/api/wall/devices')
  for(const d of devices){
   const row=document.createElement('p'),remove=document.createElement('button')
   row.textContent='Wall · '+d.username+' · expires '+new Date(d.until).toLocaleDateString()+' '
   remove.type='button';remove.textContent='Unlink'
   remove.onclick=async()=>{try{await api('/api/wall/revoke','POST',{id:d.id});row.remove()}catch(e){status.textContent=e.message}}
   row.append(remove);section.querySelector('div').append(row)
  }
 }catch{status.textContent='Wall pairing is unavailable.'}
}

async function openSecurity() {
  try {
    const { enabled } = await api('/session/two-factor');
    renderSecurity(enabled);
    const devices = await api('/api/v1/widgets/devices');
    const section = document.createElement('section');
    section.innerHTML = '<h3>Linked Android devices</h3>' +
      (devices.length ? devices.map(device => '<p>Linked ' + html(new Date(device.created).toLocaleDateString('en-GB')) +
        ' <button type="button" class="secondary" data-revoke="' + html(device.id) + '">Remove device</button></p>').join('') :
        '<p class="help">No Android devices linked.</p>');
    section.addEventListener('click', async event => {
      const button = event.target.closest('[data-revoke]');
      if (!button) return;
      try { await api('/api/v1/widgets/devices/' + button.dataset.revoke, 'DELETE'); button.closest('p').remove(); toast('Device removed'); }
      catch (error) { toast(error.message); }
    });
    $('#security-dialog').append(section);
    linkWall($('#security-dialog'));
    if (!$('#security-dialog').open) $('#security-dialog').showModal();
  } catch (error) { toast(error.message); }
}

function openCalendarImport() {
  const dialog = $('#import-dialog');
  dialog.innerHTML = '<div class="dialog-head"><h2 id="import-title">Import calendar</h2>' + closeButton() + '</div>';
  if (session.user?.role !== 'owner') {
    dialog.insertAdjacentHTML('beforeend', '<p class="help">Sign in as the household owner to import a calendar.</p>');
    if (!dialog.open) dialog.showModal();
    return;
  }
  const migration = session.timeTreeMigration ?
    '<p><a class="secondary" href="/migration/timetree/">Migrate from TimeTree</a></p>' :
    session.demo ? '' : '<p class="help">To enable the TimeTree migration tool, set <code>HUDDLE_TIMETREE_MIGRATION=1</code> in Docker.</p>';
  dialog.insertAdjacentHTML('beforeend',
    '<form><label>Calendar file<input name="calendarFile" type="file" accept=".ics,text/calendar" required></label>' +
    '<p class="help">Choose an .ics file up to 1 MB. You can review the entries before adding them.</p>' +
    '<p class="error" role="alert"></p><div class="dialog-actions"><button class="primary">Preview import</button></div></form>' + migration);
  const form = dialog.querySelector('form');
  form.onsubmit = event => {
    event.preventDefault();
    dialogAction(form, async () => {
      const file = form.elements.calendarFile.files[0];
      if (!file || file.size > 1024 * 1024) throw new Error('Choose an .ics file up to 1 MB.');
      const text = await file.text();
      const result = await api('/api/calendar/import/preview', 'POST', { text });
      if (dialog.open && dialog.contains(form)) renderImportPreview(text, result);
    });
  };
  if (!dialog.open) dialog.showModal();
}

function renderImportPreview(text, result) {
  const dialog = $('#import-dialog');
  const summary = message => '<p class="help">' + message + '</p>';
  const skipped = result.skipped.length ? '<details class="import-skipped"><summary>' + result.skipped.length +
    (result.skipped.length === 1 ? ' entry skipped' : ' entries skipped') + ' · see why</summary><ul>' + result.skipped.slice(0, 100).map(item =>
      '<li><strong>' + html(item.title) + '</strong> · ' + html(item.reason) + '</li>').join('') +
    (result.skipped.length > 100 ? '<li>Showing the first 100 skipped entries.</li>' : '') + '</ul></details>' : '';
  const count = result.ready.length;
  dialog.innerHTML = '<div class="dialog-head"><h2 id="import-title">Review calendar import</h2>' + closeButton() + '</div>' +
    summary(count ? count + ' ' + (count === 1 ? 'entry' : 'entries') + ' ready to import.' : 'There are no new supported entries in this file.') +
    (result.duplicates ? summary(result.duplicates + ' ' + (result.duplicates === 1 ? 'duplicate skipped.' : 'duplicates skipped.')) : '') + skipped +
    '<form>' + (count ? '<label>Assign entries to<select name="member" aria-label="Assign entries to">' + calendar.members.map(person =>
      '<option value="' + person.id + '">' + html(person.name) + '</option>').join('') + '</select></label>' +
      '<label class="import-select-all"><input type="checkbox" name="selectAll" checked> Select all</label>' +
      '<ul class="import-entries">' + result.ready.map(item => {
        const dateFormat = { day: 'numeric', month: 'short', year: 'numeric' };
        const date = formatDate(item.date, dateFormat) + (item.date !== item.endDate ? ' – ' + formatDate(item.endDate, dateFormat) : '');
        const time = item.time ? ' · ' + item.time + '–' + item.endTime : ' · All day';
        return '<li><label><input type="checkbox" name="entry" value="' + item.key + '" checked><span><strong>' + html(item.title) +
          '</strong><small>' + html(date + time) + (item.repeat ? ' · ' + html(repeatOptions[item.repeat]) : '') +
          (item.defaultDuration ? ' · 30-minute default' : '') + '</small></span></label></li>';
      }).join('') + '</ul>' : '') +
    '<p class="error" role="alert"></p><div class="dialog-actions"><button type="button" class="secondary" data-import-back>Choose another file</button>' +
    (count ? '<button class="primary" data-import-submit>Import ' + count + (count === 1 ? ' entry' : ' entries') + '</button>' : '') + '</div></form>';
  const form = dialog.querySelector('form');
  form.querySelector('[data-import-back]').onclick = openCalendarImport;
  if (!count) return;
  const boxes = [...form.querySelectorAll('[name=entry]')];
  const submit = form.querySelector('[data-import-submit]');
  const selectAll = form.elements.selectAll;
  form.onchange = event => {
    if (event.target === selectAll) for (const box of boxes) box.checked = selectAll.checked;
    const selected = boxes.filter(box => box.checked).length;
    selectAll.checked = selected === boxes.length;
    selectAll.indeterminate = selected > 0 && selected < boxes.length;
    submit.disabled = selected === 0;
    submit.textContent = 'Import ' + selected + (selected === 1 ? ' entry' : ' entries');
  };
  form.onsubmit = event => {
    event.preventDefault();
    dialogAction(form, async () => {
      const result = await api('/api/calendar/import', 'POST', {
        text, member: form.elements.member.value, selected: boxes.filter(box => box.checked).map(box => box.value)
      });
      dialog.close();
      await refresh();
      toast(result.imported ? 'Imported ' + result.imported + (result.imported === 1 ? ' calendar entry' : ' calendar entries') +
        (result.duplicates ? ' · ' + result.duplicates + ' already imported' : '') : 'These entries have already been imported.');
    });
  };
}

function renderAccess(issued) {
  const dialog = $('#access-dialog');
  const apiUrl = location.origin + '/api/v1/calendar';
  dialog.innerHTML = '<div class="dialog-head"><h2>Calendar access</h2>' + closeButton() + '</div>' +
    '<div class="calendar-transfer"><button type="button" id="access-import" class="secondary">Import calendar</button> <a class="secondary download" href="/calendar.ics">Download calendar (.ics)</a></div>' +
    (calendar.demo ? '<p class="help">This is a demo. Use your own hosted instance when connecting a calendar client or assistant.</p>' : '') +
    (issued ? '<div class="issued"><strong>' + (issued.type === 'feed' ? 'Private subscription URL' : 'Read-only API token') + '</strong>' +
      (issued.type === 'api' ? '<p>Send the token as a Bearer credential to <code>' + html(apiUrl) + '</code>.</p>' : '<p>Paste this URL into your calendar client’s subscription settings.</p>') +
      '<div class="copy-row"><input id="issued-value" aria-label="Access credential" readonly value="' + html(issued.value) + '"><button id="copy-access" type="button" class="secondary">Copy</button></div><small>Copy it now. You can revoke it below.</small></div>' : '') +
    '<form id="access-form"><h3>Create private access</h3><div class="form-row"><label>Type<select name="type"><option value="feed">Calendar feed</option><option value="api">Read-only API</option></select></label>' +
    '<label>Show entries for<select name="member"><option value="">Everyone</option>' + calendar.members.filter(person => person.id !== 'family').map(person => '<option value="' + person.id + '">' + html(person.name) + '</option>').join('') + '</select></label></div>' +
    '<label>Name<input name="label" maxlength="60" placeholder="e.g. Fastmail" required></label><p class="error" role="alert"></p><div class="dialog-actions"><button class="primary">Create access</button></div></form>' +
    '<section class="key-section"><h3>Active access</h3>' + (accessKeys.length ? accessKeys.map(key => '<div class="key-row"><div><strong>' + html(key.label) + '</strong><small>' +
      (key.type === 'feed' ? 'Feed' : 'API') + ' · ' + (key.member ? html(member(key.member).name) + ' + Whole family' : 'Everyone') + '</small></div><button type="button" class="danger" data-revoke="' + key.id + '">Revoke</button></div>').join('') : '<p class="help">No active access keys.</p>') + '</section>';
  $('#access-import').onclick = () => { dialog.close(); openCalendarImport(); };
  $('#copy-access')?.addEventListener('click', async () => {
    const input = $('#issued-value');
    input.select();
    try { await navigator.clipboard.writeText(input.value); toast('Copied'); } catch { toast('Select and copy the credential.'); }
  });
  $('#access-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await dialogAction(form, async () => {
      const data = Object.fromEntries(new FormData(form));
      const { token } = await api('/api/access', 'POST', data);
      accessKeys = await api('/api/access');
      renderAccess({ type: data.type, value: data.type === 'feed' ? location.origin + '/feed/' + token + '.ics' : token });
      $('#issued-value').focus();
    });
  });
  dialog.querySelectorAll('[data-revoke]').forEach(button => button.addEventListener('click', async () => {
    if (!window.confirm('Revoke this calendar access?')) return;
    try {
      await api('/api/access/' + button.dataset.revoke, 'DELETE');
      accessKeys = await api('/api/access');
      renderAccess();
      toast('Access revoked');
    } catch (error) { toast(error.message); }
  }));
}

const yearGrid = $('#year-grid');
let drag;
let scrollFrame;

function daysBetween(from, to) {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

function dragTarget(event) {
  const week = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-week]');
  if (!week) return null;
  const rect = week.getBoundingClientRect();
  const column = Math.min(6, Math.max(0, Math.floor((event.clientX - rect.left) / (rect.width / 7))));
  const day = offset(week.dataset.week, column);
  return monthOf(day) === week.dataset.month ? day : null;
}

function previewDrop(x, y) {
  const day = dragTarget({ clientX: x, clientY: y });
  const first = day && offset(day, -drag.position);
  markDrop(first, first && offset(first, drag.duration));
}

function scrollWhileDragging() {
  if (!drag?.moved) return;
  const { x, y } = drag.cursor;
  const edge = 65;
  const amount = y < edge ? -Math.ceil((edge - y) / 4) :
    y > innerHeight - edge ? Math.ceil((y - innerHeight + edge) / 4) : 0;
  if (amount) {
    window.scrollBy(0, amount);
    previewDrop(x, y);
  }
  scrollFrame = requestAnimationFrame(scrollWhileDragging);
}

function stopDrag() {
  drag = null;
  cancelAnimationFrame(scrollFrame);
  scrollFrame = undefined;
  markDrop();
}

function markDrop(first, last) {
  for (const button of yearGrid.querySelectorAll('[data-plan-day]')) {
    button.classList.toggle('drop-preview', Boolean(first && button.dataset.planDay >= first && button.dataset.planDay <= last));
  }
}

yearGrid.addEventListener('pointerdown', event => {
  const handle = event.target.closest('[data-drag]');
  if (!handle || !event.isPrimary || event.button !== 0) return;
  const item = calendar.entries.find(entry => entry.id === handle.dataset.drag);
  handle.setPointerCapture(event.pointerId);
  drag = {
    item, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    position: daysBetween(item.date, handle.dataset.anchor),
    duration: daysBetween(item.date, item.endDate), moved: false
  };
});

yearGrid.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5 && !drag.moved) return;
  drag.moved = true;
  drag.cursor = { x: event.clientX, y: event.clientY };
  previewDrop(event.clientX, event.clientY);
  if (scrollFrame === undefined) scrollFrame = requestAnimationFrame(scrollWhileDragging);
});

yearGrid.addEventListener('pointercancel', event => {
  if (event.pointerId === drag?.pointer) stopDrag();
});

yearGrid.addEventListener('pointerup', async event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  const { item, position, duration, moved } = drag;
  stopDrag();
  const day = moved && dragTarget(event);
  if (!day) return;
  const date = offset(day, -position);
  if (date === item.date) return;
  try {
    await api('/api/entries/' + item.id, 'PUT', { ...item, date, endDate: offset(date, duration) });
    await refresh();
    toast('Holiday moved');
  } catch (error) { toast(error.message); }
});

yearGrid.addEventListener('click', event => {
  const day = event.target.closest('[data-plan-day]');
  if (day) {
    selected = day.dataset.planDay;
    openEntry();
  }
  const holiday = event.target.closest('[data-holiday]');
  if (holiday) openEntry(calendar.entries.find(item => item.id === holiday.dataset.holiday));
});

function applyLayout() {
  const compact = mobile();
  if (!compact) {
    for (const selector of ['#day-dialog', '#filter-dialog', '#menu-dialog']) {
      if ($(selector).open) $(selector).close();
    }
  }
  (compact ? $('#day-dialog') : $('.calendar-layout')).append($('#agenda'));
  if (compact) $('#filter-dialog').append($('#family-filters'));
  else $('.sidebar').insertBefore($('#family-filters'), $('.sidebar-bottom'));
  (compact ? $('#mobile-add') : $('.topbar-actions')).append(addButton);
  addButton.innerHTML = '<span aria-hidden="true">+</span><span class="add-label">' + (compact ? 'Add' : addLabel) + '</span>';
  addButton.setAttribute('aria-label', addLabel);
  if (calendar) render();
}

function openDay(button, event) {
  selected = button.dataset.day;
  if (event.detail && button.classList.contains('holiday-strip')) {
    const week = button.closest('[data-week-start]');
    const bounds = week.getBoundingClientRect();
    const column = Math.min(6, Math.max(0, Math.floor((event.clientX - bounds.left) / (bounds.width / 7))));
    selected = offset(week.dataset.weekStart, column);
  }
  if (monthOf(selected) !== month) month = monthOf(selected);
  render();
  $('#day-dialog').showModal();
  $('.agenda-dismiss').focus({ preventScroll: true });
}

applyLayout();
mobileLayout.addEventListener('change', applyLayout);
$('#show-family').onclick = () => $('#filter-dialog').showModal();
$('#show-menu').onclick = () => $('#menu-dialog').showModal();
$('#import-calendar').onclick = openCalendarImport;
$('#mobile-import').onclick = () => { $('#menu-dialog').close(); openCalendarImport(); };
$('#mobile-share').onclick = () => {
  $('#menu-dialog').close();
  $('#share').click();
};
$('#mobile-sign-out').onclick = () => $('#sign-out').click();
$('#security').onclick = openSecurity;
$('#backups').onclick = () => openBackups({ api, html, closeButton, toast });
$('#mobile-backups').onclick = () => {
  $('#menu-dialog').close();
  $('#backups').click();
};
$('#mobile-security').onclick = () => {
  $('#menu-dialog').close();
  openSecurity();
};
$('#day-dialog').addEventListener('close', () => {
  if (!mobile()) return;
  $('#calendar').querySelector('.day-number[data-day="' + selected + '"]')?.focus({ preventScroll: true });
});
document.querySelectorAll('.mobile-sheet').forEach(sheet => {
  sheet.addEventListener('click', event => {
    if (event.target !== sheet) return;
    const box = sheet.getBoundingClientRect();
    if (event.clientY < box.top || event.clientX < box.left || event.clientX > box.right) sheet.close();
  });
});

$('#prev').onclick = () => changeMonth(-1);
$('#next').onclick = () => changeMonth(1);
$('#today').onclick = () => { selected = calendar.today; month = monthOf(selected); render(); };
$('#new').onclick = () => openEntry();
$('#members').onclick = event => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  filter = button.dataset.filter;
  render();
  if (mobile()) $('#filter-dialog').close();
};
$('#calendar').onclick = event => {
  if (kiosk) return;
  const button = event.target.closest('[data-day]');
  if (!button) return;
  if (mobile()) { openDay(button, event); return; }
  selected = button.dataset.day;
  if (button.dataset.entry) {
    renderAgenda(filteredEntries());
    openCalendarItem(button.dataset.entry);
  } else {
    if (monthOf(selected) !== month) month = monthOf(selected);
    render();
  }
};
$('#agenda').onclick = event => {
  const entry = event.target.closest('[data-entry]');
  if (entry) openCalendarItem(entry.dataset.entry);
  if (event.target.closest('#add-day')) openEntry();
};
$('#agenda').onchange = async event => {
  const id = event.target.dataset.complete;
  if (!id) return;
  const item = filteredEntries().find(entry => entry.id === id);
  event.target.disabled = true;
  try {
    await api(entryURL(item), 'PUT', { ...item, scope: 'one', completed: event.target.checked });
    await refresh();
  } catch (error) { event.target.checked = item.completed; event.target.disabled = false; toast(error.message); }
};
$('#edit-family').onclick = () => {
  if ($('#filter-dialog').open) $('#filter-dialog').close();
  renderFamily();
  $('#family-dialog').showModal();
};
$('#share').onclick = async () => {
  try { accessKeys = await api('/api/access'); renderAccess(); $('#access-dialog').showModal(); }
  catch (error) { toast(error.message); }
};
$('#sign-out').onclick = async () => {
  try { await api('/session', 'DELETE'); location.reload(); } catch (error) { toast(error.message); }
};
document.addEventListener('click', event => event.target.closest('[data-close]')?.closest('dialog').close());
const signInForm = $('#login-form');
function requestCode(show) {
  $('#login-code').hidden = !show;
  signInForm.elements.code.disabled = !show;
  signInForm.elements.code.required = show;
  if (!show) signInForm.elements.code.value = '';
}

requestCode(false);
signInForm.elements.username.addEventListener('input', () => requestCode(false));
signInForm.elements.password.addEventListener('input', () => requestCode(false));
signInForm.onsubmit = event => {
  event.preventDefault();
  return dialogAction(signInForm, async () => {
    const result = await api('/session', 'POST', Object.fromEntries(new FormData(signInForm)));
    if (result.requiresTwoFactor) {
      requestCode(true);
      signInForm.elements.code.focus();
      return;
    }
    signInForm.reset();
    requestCode(false);
    await start();
  });
};

function openRequestedPage() {
  if (openedLink) return;
  openedLink = true;
  if (pairing && !session.demo) {
    const dialog = $('#device-pair-dialog');
    dialog.innerHTML = '<div class="dialog-head"><h2>Connect Android widgets</h2>' + closeButton() + '</div>' +
      '<p>Allow the device you’re setting up to display household data and update shopping ticks and reminders as <strong>' +
      html(session.user.username) + '</strong>?</p><div class="dialog-actions"><button type="button" class="primary" id="device-approve">Approve device</button></div>';
    $('#device-approve').onclick = async event => {
      event.target.disabled = true;
      try {
        await api('/api/v1/widgets/pair/approve', 'POST', { challenge: pairing });
        dialog.innerHTML = '<div class="dialog-head"><h2>Device approved</h2>' + closeButton() +
          '</div><p>Return to Widgets &amp; Settings and select Finish connection.</p>';
      } catch (error) { event.target.disabled = false; toast(error.message); }
    };
    dialog.showModal();
    return;
  }
  if (!kiosk && link.get('open') === 'import-calendar') {
    openCalendarImport();
    return;
  }
  const date = link.get('date');
  if (listsPage || kiosk || planner || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || !['day', 'event', 'add-event', 'add-task'].includes(link.get('open'))) return;
  selected = date;
  month = monthOf(date);
  render();
  const action = link.get('open');
  if (action === 'add-event' || action === 'add-task') openEntry(undefined, action === 'add-task' ? 'reminder' : 'event');
  else if (action === 'event' && filteredEntries().some(item => item.id === link.get('id'))) openCalendarItem(link.get('id'));
  else $('#day-dialog').showModal();
}

async function start() {
  session = await api('/session');
  $('#login').hidden = session.signedIn;
  $('#app').hidden = !session.signedIn;
  const owner = session.user?.role === 'owner';
  $('#edit-family').hidden = !owner;
  $('#share').hidden = !owner;
  $('#mobile-share').hidden = !owner;
  $('#import-calendar').hidden = $('#mobile-import').hidden = !session.signedIn || kiosk;
  $('#backups').hidden = $('#mobile-backups').hidden = !owner || session.demo || kiosk;
  for (const selector of ['#sign-out', '#mobile-sign-out', '#security', '#mobile-security']) {
    $(selector).hidden = session.demo || kiosk || !session.signedIn;
  }
  if (session.signedIn) {
    await refresh();
    openRequestedPage();
    if (mealsPage && !$('#lists-view meal-planner')) {
      $('#lists-view').setAttribute('aria-label','Meal plan');
      $('#lists-view').removeAttribute('aria-labelledby');
      $('#lists-view').append(document.createElement('meal-planner'));
    }
    if (snapPage && !$('#lists-view huddle-snap')) {
      $('#lists-view').setAttribute('aria-label','Huddle Snap');
      $('#lists-view').removeAttribute('aria-labelledby');
      $('#lists-view').append(document.createElement('huddle-snap'));
    }
    if (!snapPage && !mealsPage && listsPage && !listTools) listTools = await setupLists({ api, html, closeButton, dialogAction, toast, today: calendar.today });
  }
}

start().catch(error => toast(error.message));
if (kiosk) setInterval(() => {
  if (calendar) refresh().catch(error => toast(error.message));
}, 30_000);
