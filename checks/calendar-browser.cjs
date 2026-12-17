const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { chromium, devices } = require('playwright');

const directory = mkdtempSync(join(tmpdir(), 'huddle-browser-'));
const server = spawn(process.execPath, ['server.js', '--demo'], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: '0', HUDDLE_DATA_DIR: directory }
});
const exited = once(server, 'exit');

async function checkWidth(page) {
  const box = await page.evaluate(() => {
    const calendar = document.querySelector('#calendar');
    const width = element => element.getBoundingClientRect().width;
    const columns = [...calendar.querySelector('.weekdays').children].map(width);
    const cells = [...calendar.querySelector('.week-backgrounds').children].map(width);
    return { region: width(calendar.closest('.calendar-layout')), agenda: width(document.querySelector('#agenda')), calendar: width(calendar), columns, cells, overflow: document.documentElement.scrollWidth > innerWidth, screen: innerWidth };
  });
  assert.equal(box.overflow, false);
  assert.equal(box.columns.length, 7);
  assert.ok(Math.max(...box.columns) - Math.min(...box.columns) < 1);
  assert.deepEqual(box.columns, box.cells);
  if (box.screen <= 760) assert.ok(Math.abs(box.calendar - box.region) < 1);
  else assert.ok(box.calendar + (box.screen > 980 ? box.agenda : 0) >= box.region - 20);
}

(async () => {
  const port = await Promise.race([
    new Promise(resolve => server.stdout.on('data', chunk => {
      const match = String(chunk).match(/listening on port (\d+)/);
      if (match) resolve(match[1]);
    })),
    exited.then(([code]) => { throw new Error('Demo exited with code ' + code); })
  ]);
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?
    { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {});
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], defaultBrowserType: 'chromium' });
    const origin = 'http://127.0.0.1:' + port;
    await page.goto(origin);
    await page.locator('#calendar .day-number').first().waitFor();
    await checkWidth(page);
    const data = await (await page.request.get(origin + '/api/calendar')).json();
    const [year, month] = data.today.split('-').map(Number);
    let distance = (2027 - year) * 12 + 11 - month;
    while (distance) {
      await page.locator(distance > 0 ? '#next' : '#prev').click();
      distance -= Math.sign(distance);
    }
    assert.equal(await page.locator('#month-title').textContent(), 'November 2027');
    if (!data.today.startsWith('2027-11')) assert.equal(await page.locator('#calendar .entry-chip, #calendar .holiday-strip').count(), 0);
    for (const [width, height] of [[390, 664], [664, 390], [820, 900], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await checkWidth(page);
    }
    await page.locator('#today').click();
    await page.getByRole('button', { name: 'New entry' }).click();
    await page.locator('#entry-form [name=title]').fill('Recurring browser check');
    await page.locator('#entry-form [name=frequency]').selectOption('fortnightly');
    await page.locator('#entry-form [name=repeatEnd]').selectOption('count');
    await page.locator('#entry-form [name=count]').fill('3');
    await page.getByRole('button', { name: 'Save entry' }).click();
    await page.locator('.agenda-entry').filter({ hasText: 'Recurring browser check' }).waitFor();
    await page.locator('.agenda-entry').filter({ hasText: 'Recurring browser check' }).click();
    assert.equal(await page.locator('#entry-form [name=scope]').inputValue(), 'one');
    await page.locator('#entry-dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 760 });
    const text = [
      'BEGIN:VCALENDAR', 'VERSION:2.0',
      'BEGIN:VEVENT', 'UID:browser-import-test', 'DTSTART;VALUE=DATE:' + data.today.replaceAll('-', ''),
      'SUMMARY:Imported browser check', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:browser-import-unsupported', 'DTSTART;VALUE=DATE:' + data.today.replaceAll('-', ''),
      'SUMMARY:Complex repeat', 'RRULE:FREQ=MINUTELY', 'END:VEVENT', 'END:VCALENDAR'
    ].join('\r\n');
    const beginImport = async () => {
      await page.locator('.mobile-nav').getByRole('button', { name: 'More' }).click();
      await page.locator('#menu-dialog').getByRole('button', { name: 'Import calendar' }).click();
      const importDialog = page.locator('#import-dialog');
      await importDialog.getByLabel('Calendar file').setInputFiles({
        name: 'browser-check.ics', mimeType: 'text/calendar', buffer: Buffer.from(text)
      });
      await importDialog.getByRole('button', { name: 'Preview import' }).click();
      await importDialog.getByRole('heading', { name: 'Review calendar import' }).waitFor();
      return importDialog;
    };
    const review = await beginImport();
    await review.getByText('1 entry skipped · see why').click();
    await review.getByText('This event uses an unsupported repeat interval.').waitFor();
    assert.equal(await page.locator('#calendar').getByText('Imported browser check').count(), 0);
    await review.getByRole('button', { name: 'Import 1 entry' }).click();
    await page.locator('#calendar').getByText('Imported browser check').first().waitFor();
    const duplicate = await beginImport();
    await duplicate.getByText('1 duplicate skipped.').waitFor();
    assert.equal(await duplicate.getByRole('button', { name: /Import \d+ entr/ }).count(), 0);
    console.log('Calendar width, recurrence and mobile import browser checks passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  server.kill();
  await exited;
  rmSync(directory, { recursive: true, force: true });
});
