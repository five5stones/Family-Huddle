const $ = selector => document.querySelector(selector);
const editor = $('#editor');
const editForm = $('#edit-form');
const timezone = $('#load-file').elements.timezone;
const sourceStatus = $('#source-status');
const filesStatus = $('#files-status');
const editStatus = $('#edit-status');
const pageSize = 25;
let sources = [];
let changes = {};
let review;
let page = 0;
let editedId = '';
let modifying = false;
const html = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

async function api(path, value) {
  const response = await fetch('./api/' + path, value === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'The request failed.');
  return payload;
}

function message(element, text, error = false) {
  element.textContent = text;
  element.classList.toggle('error', error);
}

function download(name, data, type = 'text/calendar') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function requestData(files = sources, edits = changes) {
  return { sources: files, changes: edits, timezone: timezone.value.trim() };
}

async function load(files) {
  message(sourceStatus, 'Checking calendar events…');
  const result = await api('review', requestData(files, {}));
  sources = files;
  changes = {};
  review = result;
  page = 0;
  $('#status-filter').value = '';
  $('#group-filter').value = '';
  $('#search').value = '';
  $('#raw').hidden = sources.length !== 1;
  $('#review-card').hidden = false;
  $('#files-card').hidden = false;
  message(sourceStatus, 'Loaded ' + files.map(file => file.name).join(', ') + '.');
  render();
}

async function update(next) {
  if (modifying) throw new Error('Wait for the current review to finish.');
  modifying = true;
  try {
    review = await api('review', requestData(sources, next));
    changes = next;
    render();
  } finally { modifying = false; }
}

function groupOptions(initial, groups, selected) {
  return '<option value="">' + initial + '</option>' + groups.map(name =>
    '<option value="' + html(name) + '"' + (name === selected ? ' selected' : '') + '>' + html(name) + '</option>').join('');
}

function resetDownloads() {
  $('#downloads').replaceChildren();
  message(filesStatus, '');
}

function render() {
  const ready = review.rows.filter(row => !row.excluded && !row.issues.length).length;
  const issues = review.rows.filter(row => !row.excluded && row.issues.length).length;
  const excluded = review.rows.filter(row => row.excluded).length;
  $('#stats').innerHTML = [ready + ' ready', issues + ' need review', excluded + ' excluded', review.duplicates + ' duplicates removed'].map(label =>
    '<span class="stat">' + label + '</span>').join('');
  const groups = [...new Set(review.rows.map(row => row.group))].sort((a, b) => a.localeCompare(b, 'en-GB'));
  for (const [selector, header] of [['#group-filter', 'All groups'], ['#rename-group', 'Choose group']]) {
    const field = $(selector);
    field.innerHTML = groupOptions(header, groups, field.value);
  }
  $('#known-groups').innerHTML = groups.map(name => '<option value="' + html(name) + '"></option>').join('');
  $('#prepare-files').disabled = ready === 0;
  resetDownloads();
  renderRows();
}

function renderRows() {
  const key = $('#search').value.trim().toLowerCase();
  const status = $('#status-filter').value;
  const group = $('#group-filter').value;
  const filtered = review.rows.filter(row => {
    if (group && row.group !== group) return false;
    if (status === 'excluded' && !row.excluded || status === 'issues' && (row.excluded || !row.issues.length) ||
      status === 'ready' && (row.excluded || row.issues.length)) return false;
    return !key || [row.title, row.label, row.group, row.timing.date].some(field => field.toLowerCase().includes(key));
  });
  page = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const shown = filtered.slice(page * pageSize, page * pageSize + pageSize);
  $('#rows').innerHTML = shown.length ? shown.map(row => {
    const { date, endDate, time, endTime, allDay } = row.timing;
    const range = date && endDate && endDate > date ? date + ' – ' + endDate : date;
    const when = date ? range + (allDay ? ' · All day' : time ? ' · ' + time + (endTime ? '–' + endTime : '') : '') : 'Date unavailable';
    const state = row.excluded ? 'Excluded' : row.issues.length ? 'Needs review' : row.recurring && !row.once ? 'Repeats' : 'Ready';
    return '<article class="row"><div><strong>' + html(row.title) + '</strong><small>' + html(when + ' · ' + row.group + ' · ' + state) + '</small>' +
      (!row.excluded && row.issues.length ? '<small class="issue">' + html(row.issues.join(' ')) + '</small>' : '') +
      '</div><button type="button" class="secondary" data-edit="' + row.id + '" aria-label="Edit ' + html(row.title) + '">Edit</button></article>';
  }).join('') : '<p class="row-empty">No events match this view.</p>';
  $('#page-count').textContent = filtered.length ? (page * pageSize + 1) + '–' + (page * pageSize + shown.length) + ' of ' + filtered.length : '0 events';
  $('#previous').disabled = page === 0;
  $('#next').disabled = (page + 1) * pageSize >= filtered.length;
}

function syncTiming() {
  const controls = editForm.elements;
  const change = controls.changeTiming.checked;
  const allDay = controls.allDay.checked;
  $('#timing').hidden = !change;
  $('#times').hidden = allDay;
  $('#all-day-fields').hidden = !allDay;
  controls.date.required = change;
  controls.endDate.required = change && allDay;
  controls.time.required = change && !allDay;
  controls.endTime.required = change && !allDay;
}

function openEditor(row) {
  editedId = row.id;
  const controls = editForm.elements;
  controls.title.value = row.title;
  controls.group.value = row.group;
  controls.notes.value = row.notes;
  controls.changeTiming.checked = Boolean(changes[row.id]?.timing);
  for (const name of ['date', 'endDate', 'time', 'endTime']) controls[name].value = row.timing[name] || '';
  controls.allDay.checked = row.timing.allDay;
  controls.holiday.checked = row.timing.holiday || false;
  controls.once.checked = row.once;
  controls.excluded.checked = row.excluded;
  $('#once').hidden = !row.recurring;
  $('#edit-issues').textContent = row.issues.join(' ');
  message(editStatus, '');
  syncTiming();
  editor.showModal();
}

$('#load-file').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    const files = [...event.currentTarget.elements.files.files];
    if (!files.length || files.length > 25 || files.reduce((sum, file) => sum + file.size, 0) > 12 * 1024 * 1024) throw new Error('Choose up to 25 files totalling no more than 12 MB.');
    await load(await Promise.all(files.map(async file => ({ name: file.name, text: await file.text() }))));
  } catch (error) { message(sourceStatus, error.message, true); }
  finally { button.disabled = false; }
};
$('#sample').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await load([await api('sample')]); }
  catch (error) { message(sourceStatus, error.message, true); }
  finally { button.disabled = false; }
};
$('#export-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const credentials = Object.fromEntries(new FormData(form));
  form.elements.password.value = '';
  button.disabled = true;
  message(sourceStatus, 'Exporting from TimeTree. Large calendars can take a few minutes.');
  try {
    const request = api('export-timetree', credentials);
    delete credentials.password;
    await load([await request]);
  } catch (error) { message(sourceStatus, error.message, true); }
  finally { button.disabled = false; }
};
$('#raw').onclick = () => download(sources[0].name, sources[0].text);
timezone.addEventListener('change', async () => {
  if (!sources.length) return;
  try { await update(changes); } catch (error) { message(sourceStatus, error.message, true); }
});
for (const selector of ['#search', '#status-filter', '#group-filter']) $(selector).addEventListener('input', () => { page = 0; renderRows(); });
$('#previous').onclick = () => { page--; renderRows(); };
$('#next').onclick = () => { page++; renderRows(); };
$('#rows').onclick = event => {
  const id = event.target.closest('[data-edit]')?.dataset.edit;
  if (id) openEditor(review.rows.find(row => row.id === id));
};
$('#close-editor').onclick = () => editor.close();
editForm.onchange = syncTiming;
editForm.onsubmit = async event => {
  event.preventDefault();
  const controls = editForm.elements;
  const row = review.rows.find(item => item.id === editedId);
  const patch = { group: controls.group.value.trim(), once: controls.once.checked, excluded: controls.excluded.checked };
  if (controls.title.value.trim() !== row.title || Object.hasOwn(changes[row.id] || {}, 'title')) patch.title = controls.title.value;
  if (controls.notes.value !== row.notes || Object.hasOwn(changes[row.id] || {}, 'notes')) patch.notes = controls.notes.value;
  if (controls.changeTiming.checked) patch.timing = {
    date: controls.date.value, endDate: controls.endDate.value, time: controls.time.value, endTime: controls.endTime.value,
    allDay: controls.allDay.checked, holiday: controls.holiday.checked
  };
  const save = editForm.querySelector('.primary');
  save.disabled = true;
  try { await update({ ...changes, [editedId]: patch }); editor.close(); }
  catch (error) { message(editStatus, error.message, true); }
  finally { save.disabled = false; }
};
const updateRename = () => { $('#rename').disabled = !$('#rename-group').value || !$('#rename-name').value.trim(); };
$('#rename-group').onchange = updateRename;
$('#rename-name').oninput = updateRename;
$('#rename').onclick = async event => {
  const button = event.currentTarget;
  const from = $('#rename-group').value;
  const to = $('#rename-name').value.trim();
  const next = { ...changes };
  for (const row of review.rows.filter(item => item.group === from)) next[row.id] = { ...next[row.id], group: to };
  button.disabled = true;
  try { await update(next); $('#rename-name').value = ''; }
  catch (error) { message(filesStatus, error.message, true); }
  finally { updateRename(); }
};
$('#prepare-files').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const data = await api('download', requestData());
    const waiting = data.rows.filter(row => row.excluded || row.issues.length).length;
    message(filesStatus, data.files.length + ' files ready.' + (waiting ? ' ' + waiting + ' excluded or unresolved entries are listed in the review report.' : ''));
    const list = $('#downloads');
    list.replaceChildren();
    for (const file of data.files) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = file.group + ' · ' + file.count + (file.count === 1 ? ' entry' : ' entries');
      const save = document.createElement('button');
      save.className = 'secondary';
      save.textContent = 'Download .ics';
      save.setAttribute('aria-label', 'Download ' + file.name);
      save.onclick = () => download(file.name, file.text);
      item.append(label, save);
      list.append(item);
    }
  } catch (error) { message(filesStatus, error.message, true); }
  finally { button.disabled = false; }
};
$('#review-report').onclick = () => {
  const skipped = review.rows.filter(row => row.issues.length || row.excluded).map(({ title, timing, group, excluded, issues }) =>
    ({ title, date: timing.date, group, excluded, issues }));
  download('migration-review.json', JSON.stringify({ timezone: review.timezone, duplicates: review.duplicates, skipped }, null, 2), 'application/json');
};

api('config').then(config => {
  $('#export-form').hidden = !config.localExport;
  $('#preview-note').hidden = config.localExport;
}).catch(error => message(sourceStatus, error.message, true));
