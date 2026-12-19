export async function openBackups({ api, html, closeButton, toast }) {
  const dialog = document.querySelector('#backup-dialog');
  const root = '/api/backups';
  let settings;
  let listing;
  let draft;
  let review;
  const date = value => new Date(value).toLocaleString('en-GB', { timeZone: settings.timezone });
  const query = values => new URLSearchParams(values).toString();
  const label = folder => folder ? 'Backup mount / ' + folder : 'Backup mount';

  async function browse(folder, displayErrors = true) {
    try { listing = await api(root + '/folders?' + query({ folder })); }
    catch (error) {
      listing = { folder, files: [], directories: [], error: error.message };
      if (displayErrors) toast(error.message);
    }
    render();
  }

  function render() {
    const last = settings.config.lastRun;
    const restoration = settings.restore;
    const folder = listing.folder;
    const up = folder.split('/').slice(0, -1).join('/');
    dialog.innerHTML = '<div class="dialog-head"><h2 id="backup-heading">Backups</h2>' + closeButton() + '</div>' +
      (restoration ? '<p class="help">' + (restoration.status === 'restored' ? 'Restored on ' + html(date(restoration.time)) : 'Last restore failed. Your original database is available.') +
        (restoration.recovery ? ' · <a class="backup-link" href="' + root + '/download?' + html(query({ recovery: 1, name: restoration.recovery })) +
        '">Download pre-restore copy</a>' : '') + '</p>' : '') +
      '<form id="backup-schedule"><h3>Schedule</h3><label class="backup-check"><input type="checkbox" name="enabled"' + (draft.enabled ? ' checked' : '') + '> Enable scheduled backups</label>' +
      '<label>Cron schedule<input class="cron-input" name="cron" maxlength="96" value="' + html(draft.cron) + '" required spellcheck="false"></label>' +
      '<p class="help">Minute, hour, day of month, month, weekday. <code>0 3 * * *</code> runs daily at 03:00 in ' + html(settings.timezone) + '.</p>' +
      '<div class="backup-inline"><span>Scheduled destination · ' + html(label(draft.folder)) + '</span><button type="button" class="secondary" data-use-folder>Use this folder</button></div>' +
      '<div class="dialog-actions"><button class="primary">Save schedule</button></div></form>' +
      (last ? '<p class="help">Last backup · ' + html(date(last.time)) + (last.error ? ' · ' + html(last.error) : ' · ' + html(label(last.folder))) + '</p>' : '') +
      '<section class="backup-section"><div class="backup-inline"><h3>Backup files</h3><button type="button" class="secondary" data-run-backup>Back up now</button></div>' +
      '<p class="help">' + html(label(folder)) + '</p><div class="backup-folder-list">' + (folder ? '<button type="button" class="secondary" data-folder="' + html(up) + '">Up one folder</button>' : '') +
      listing.directories.map(name => '<button type="button" class="secondary" data-folder="' + html(folder ? folder + '/' + name : name) + '">' + html(name) + '</button>').join('') + '</div>' +
      (listing.error ? '<p class="error" role="alert">' + html(listing.error) + '</p>' : '') +
      (listing.files.length ? '<ul class="backup-files">' + listing.files.map(file => '<li><div><strong>' + html(date(file.time)) + '</strong><small>' + html(file.name) + '</small></div>' +
        '<a class="secondary" href="' + root + '/download?' + html(query({ folder, name: file.name })) + '">Download</a>' +
        '<button type="button" class="secondary" data-review-file="' + html(file.name) + '">Review restore</button></li>').join('') + '</ul>' :
        !listing.error ? '<p class="help">No backups in this folder.</p>' : '') + '</section>' +
      '<form id="backup-upload" class="backup-section"><h3>Restore from a file</h3><label>SQLite backup<input name="file" type="file" accept=".sqlite,.sqlite3,.db" required></label>' +
      '<div class="dialog-actions"><button class="secondary">Review upload</button></div></form>' +
      '<p id="backup-status" role="status" class="help"></p>';
  }

  async function action(control, fn) {
    control.disabled = true;
    try { await fn(); }
    catch (error) {
      const status = dialog.querySelector('#backup-status');
      if (status) {
        status.textContent = error.message;
        status.className = 'error';
      } else toast(error.message);
    } finally { control.disabled = false; }
  }

  function showReview(result) {
    review = result;
    const { entries, members, lists } = result.details;
    dialog.innerHTML = '<div class="dialog-head"><h2 id="backup-heading">Review restore</h2>' + closeButton() + '</div>' +
      '<p>Backup contains ' + entries + ' calendar records, ' + members + ' family members and ' + lists + ' lists.</p>' +
      '<p class="help">Restoring replaces the household data, signs everyone out and restarts Family Huddle. A recovery copy of the current database is saved first.</p>' +
      '<form id="backup-restore"><label>Type RESTORE to confirm<input name="confirmation" autocomplete="off" pattern="RESTORE" required></label>' +
      '<p id="backup-status" role="status" class="help"></p><div class="dialog-actions">' +
      '<button type="button" class="secondary" data-back>Back</button><button class="danger">Restore backup</button></div></form>';
  }

  dialog.oninput = event => {
    if (event.target.form?.id === 'backup-schedule') {
      const fields = event.target.form.elements;
      draft = { ...draft, cron: fields.cron.value, enabled: fields.enabled.checked };
    }
  };

  dialog.onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-folder')) action(button, () => browse(button.dataset.folder));
    if (button.hasAttribute('data-use-folder')) { draft.folder = listing.folder; render(); }
    if (button.hasAttribute('data-run-backup')) action(button, async () => {
      const result = await api(root + '/run', 'POST', { folder: listing.folder });
      settings = await api(root);
      await browse(result.folder);
      toast('Backup saved');
    });
    if (button.hasAttribute('data-review-file')) action(button, async () => {
      showReview(await api(root + '/restore/preview', 'POST', { folder: listing.folder, name: button.dataset.reviewFile }));
    });
    if (button.hasAttribute('data-back')) render();
  };

  dialog.onsubmit = event => {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector('button[type=submit],button:not([type])');
    if (!submit) return;
    action(submit, async () => {
      if (form.id === 'backup-schedule') {
        settings.config = await api(root + '/settings', 'PUT', { ...draft, enabled: form.elements.enabled.checked, cron: form.elements.cron.value });
        draft = { ...settings.config };
        render();
        toast('Backup schedule saved');
      } else if (form.id === 'backup-upload') {
        const file = form.elements.file.files[0];
        if (!file || file.size > 128 * 1024 * 1024) throw new Error('Choose a SQLite backup up to 128 MB.');
        const response = await fetch(root + '/restore/preview', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        showReview(result);
      } else if (form.id === 'backup-restore') {
        await api(root + '/restore', 'POST', { token: review.token, confirmation: form.elements.confirmation.value });
        dialog.innerHTML = '<div class="dialog-head"><h2 id="backup-heading">Restoring backup</h2></div>' +
          '<p>Docker restarts Family Huddle. If you started it from a terminal, start it again there.</p>' +
          '<div class="dialog-actions"><a class="primary" href="/">Open Family Huddle</a></div>';
      }
    });
  };

  try {
    settings = await api(root);
    draft = { ...settings.config };
    try { listing = await api(root + '/folders?' + query({ folder: draft.folder })); }
    catch { await browse('', false); }
    render();
    if (!dialog.open) dialog.showModal();
  } catch (error) { toast(error.message); }
}
