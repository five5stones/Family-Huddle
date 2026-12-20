# Family Huddle

Family Huddle is a household calendar with a wall-style month view, member colours, a display-only kiosk view, and a year view for planning holidays.

Android phones can use the [Family Huddle app and home-screen widgets](android/README.md) with the same self-hosted calendar and lists.

## Run with Docker

Use Docker Engine with the Compose plugin. The image runs Family Huddle as a non-root user and includes Tesseract for local receipt scanning.

### Home server or VPS with HTTPS

Clone this repository on your server. From the checkout:

```sh
cp .env.example .env
```

Edit `.env`. Set `HUDDLE_PASSWORD` to a strong password of 12–256 characters and leave `HUDDLE_SECURE_COOKIE=1`. The first user signs in as `owner` unless you set `HUDDLE_OWNER_USERNAME`. The default household time zone is `Europe/London`.

**If you already run a reverse proxy**, start Family Huddle and route your HTTPS hostname to `127.0.0.1:3000` on the Docker host:

```sh
docker compose up -d --build
```

If your proxy is another container, connect it to the Family Huddle Compose network and route to `family-huddle:3000`.

**If you want the included Caddy proxy**, set `HUDDLE_DOMAIN` in `.env` to your hostname. Point that hostname at the server and allow Caddy to receive traffic on TCP ports 80 and 443. Then run:

```sh
docker compose -f compose.yaml -f compose.https.yaml up -d --build
```

Open `https://your-hostname`. Caddy can obtain a public certificate when the domain and ports are reachable. For a LAN-only hostname, use an HTTPS proxy whose certificate your household devices trust. An external service such as Fastmail needs to be able to reach your HTTPS calendar feed.

### Local HTTP test

Leave `HUDDLE_BIND_IP=127.0.0.1` and set `HUDDLE_SECURE_COOKIE=0` in `.env`. Run `docker compose up -d --build` and open `http://127.0.0.1:3000` on the Docker host. Set the cookie back to `1` when switching to HTTPS.

### Optional TimeTree migration

Set `HUDDLE_TIMETREE_MIGRATION=1` in `.env` and run your usual `docker compose up -d --build` command. Sign in as the household owner, then open **Import calendar → Migrate from TimeTree**. Load your `.ics` export, tidy up events and assign each reviewed group to a member or the whole family. When you finish, set the migration flags back to `0` and rebuild. Imported events stay in the calendar.

For direct export from TimeTree, also set `HUDDLE_TIMETREE_DIRECT_EXPORT=1` before you rebuild. Open Family Huddle over HTTPS, then expand **Export directly from TimeTree**. Enter your TimeTree email, password and calendar web address. The Docker build installs the community exporter for this option. The exporter uses TimeTree’s unofficial web interface. If direct export is unavailable, you can upload an existing `.ics` file. The [standalone migration tool](tools/timetree-migration/README.md) can also run on your computer.

### Data, updates and backups

The `huddle-data` volume holds the household SQLite database. Keep one Family Huddle container per data volume. Use `docker compose ps` to check health, and `docker compose logs -f family-huddle` to see startup logs. When using the Caddy override, use both Compose files for lifecycle commands.

Sign in as the owner and open **Backups** in the sidebar or under **More** on mobile. Choose a folder under the backup mount, then use **Back up now** or save a five-field cron schedule. For example, `0 3 * * *` runs daily at 03:00 and `0 3 * * 0` runs on Sundays at 03:00. The scheduler uses the household time zone and runs while Family Huddle is up. It skips missed runs while offline.

By default the destination is the separate `huddle-backups` Docker volume. To send the files to a host folder, USB drive or mounted NAS share, set `HUDDLE_BACKUP_MOUNT` in `.env` to an existing directory writable by the container's UID 1000 and recreate the container. You can select subfolders inside that mount in the app. Keep a copy off the host for recovery if the host fails. The app keeps snapshots until you remove them.

To restore, select **Review restore** beside a saved snapshot or upload a `.sqlite` snapshot. Check the details and type **RESTORE**. The app replaces the household database, clears active sessions and restarts under Docker. A copy of the previous database is saved in the live data volume and can be downloaded from **Backups** after you sign in again. The host's owner password and environment settings continue to apply. Run the start command again after a restore if you're running the app directly in a terminal.

The GUI restores standalone `.sqlite` snapshots created by the backup screen. Keep Docker volume archives and the environment configuration as a separate disaster-recovery copy. For a non-Docker installation, set `HUDDLE_BACKUP_ROOT` to an existing backup directory or use the default `backups` subfolder of the data directory.

To update, pull the latest code and repeat the same `up -d --build` command. The data volume survives rebuilds and normal `down` operations. Back up the database before upgrades. This example makes a consistent archive while the app is stopped:

```sh
docker compose stop family-huddle
docker compose run --rm -T --no-deps --entrypoint tar family-huddle -C /var/lib/family-huddle -czf - . > family-huddle-backup.tar.gz
docker compose start family-huddle
```

Keep your `.env` and backup private. If you store OpenRouter settings through **Scan settings**, keep the matching `HUDDLE_OCR_ENCRYPTION_KEY` with your recovery configuration. The optional OpenRouter variables are listed in `.env.example`.

### Android home-screen widgets

After upgrading the Docker server, open Family Huddle on Android and tap **Connect Family Huddle** at the bottom of a widget. Sign in to your household if prompted, then tap **Approve device**. The app fetches the events for the selected week. If the approval page stays open, tap **Finish widget connection**. Pairing requires a private household installation reachable by the phone over HTTPS.

## Run it

Use Node.js 24 or later. No package installation is needed.

```sh
npm run dev
```

Open http://localhost:3000. The demo contains sample entries and requires no password. Use the demo for local testing or behind an authenticated preview.

For a private household, run the app behind HTTPS with these environment variables.

| Variable | Value |
| --- | --- |
| `HUDDLE_PASSWORD` | Password for the household owner, at least 12 characters |
| `HUDDLE_OWNER_USERNAME` | Household owner username (default `owner`) |
| `HUDDLE_TIMEZONE` | IANA time zone, such as `Europe/London` (default) |
| `HUDDLE_DATA_DIR` | Persistent directory for SQLite (default `data/household`) |
| `PORT` | HTTP listen port (default `3000`) |
| `HOST` | Listen address (default `0.0.0.0`) |
| `HUDDLE_SECURE_COOKIE` | Defaults to `1`. Use `0` only for trusted local HTTP testing. |

Start the password-protected app with `npm start` and sign in as `owner`, or use your configured owner username. The SQLite database holds the entries, family profiles, account and two-factor setup data, and hashed access tokens. Use a private persistent volume and a protected, SQLite-aware backup. Preserve the original database when upgrading. Older shared-password sessions expire when you switch to individual logins.

## Family accounts

The owner can add a family member, open their profile, and choose **Manage login** to create a username and password. Members sign in to the shared calendar and can add and edit entries. The owner manages family profiles and login credentials, and can issue or revoke private feed and API keys. Resetting a member password signs them out on other devices and keeps their two-factor setup. Removing a member login signs them out and clears their two-factor setup while keeping their profile and calendar entries.

Each signed-in user can enable time-based two-factor authentication in **Account security**. On mobile, find it under **More**. Add the setup key to an authenticator app, then enter its six-digit code. Save the one-time recovery codes in a password manager. Use a recovery code if you cannot access your authenticator. Enable or disable two-factor authentication from your own account. The demo opens with sample data, and individual logins and two-factor setup are available on a password-protected installation.

## Calendar views

- The calendar has timed events, date-only reminders you can mark done, and holiday strips. Tap or click a day number to see all entries for that day and add one.
- Set each member's name and colour from the **Family members** controls. Pick any colour or enter its six-digit hex code. Each person has a distinct saved colour. Choosing a person in the sidebar shows their entries and entries for the whole family.
- Open **Holiday planner** for the year view. Choose a date, pick a one- or two-week preset or set the last day directly, then choose the people involved. Drag the strip by its handle to shift the entire block. The edit form provides an exact-date option for keyboard use and for moving a holiday to another year.
- Open `/kiosk` in a browser or dashboard web view. It uses the household session, refreshes every 30 seconds, and hides editing controls. This version provides a standalone kiosk page. Cross-origin embedding is disabled.

## Family lists

Open **Lists** from the sidebar or mobile tab.

- **Birthdays** tracks friends and extended family without creating login profiles. Enter the day and month, and optionally the birth year to calculate their age at each occurrence. Birthdays appear every year in the calendar and in the upcoming list. A 29 February birthday appears on 28 February in non-leap years.
- **Shopping** supports multiple shared lists. Open an item's details to add a store, product URL, aisle and price. Select a store to order items by aisle and optionally filter to one aisle. Items without store assignments remain available under **No aisle**. Swipe right to tick off or restore an item and swipe left to open its details. Buttons and checkboxes provide the same actions. Products are saved in the household catalogue. Type a name or pack size in the add field, or open **Products**, to add an existing item to the selected list. **In the trolley** can be collapsed, and checked items drop out of the list after 12 hours. The catalogue and receipt history remain available.
- **Receipt entry** accepts pasted or typed text with one item and amount per line, such as `Oat milk 1.65`. Review the matched items and prices before applying them to one store. Shopping links and aisles stay attached to their items. Prices use GBP.
- **Cards & Invite Lists** lets you paste one recipient per line into reusable groups such as a school class or workplace. Choose a year for an annual list, or use a persistent checklist for an invitation.

## Calendar clients and assistants

The household owner can choose **Import calendar** beside **Export calendar**, or under **More** on mobile. Upload an iCalendar `.ics` file of up to 1 MB and 2,000 events. The review shows importable entries, duplicates, and reasons for any skipped entries. Choose which entries to import and their family assignment, then confirm. Import takes a snapshot from the file. Repeat imports skip entries already imported.

Import handles all-day dates, single-day timed events, and supported repeat schedules in the household’s time zone. Multiple all-day dates appear as a holiday strip. The review flags overnight events, unsupported recurrences and time zones, and timed event series from a different time zone. A timed event without an end time gets a 30-minute slot where possible and is labelled in the review.

**Calendar access** lets you download a calendar snapshot or create a revocable credential. The optional person scope includes entries for that person and whole-family entries. Credentials are shown once. Create a new credential if one is lost.

- **Private feed**. Paste the generated HTTPS URL into the subscribing app's calendar settings. The client decides when it refreshes. The feed publishes reminders and holidays as free, all-day calendar entries. A standalone, reachable deployment is needed for outside services like Fastmail or IONOS to reach the feed. This is a one-way subscription.
- **Read-only API**. Send a Bearer token to `GET /api/v1/calendar`. Optional `from` and `to` query parameters accept inclusive `YYYY-MM-DD` values and match overlapping entries. The JSON response contains `timezone`, `members` and `entries`. Each entry has a `kind` of `event`, `reminder`, `holiday` or `birthday`. Birthday occurrences include the age when a birth year is known. A request without dates includes birthdays for the current and following calendar years. A request with only one bound uses the rest of that bound’s year for birthdays. If specifying both, use up to 21 calendar years. Calendar subscriptions and exports include an annual birthday series with a stable title. A holiday's `endDate` is inclusive. Events have household-local `time` and `endTime`. The API token only grants access to this read endpoint.

```sh
curl -H "Authorization: Bearer ${HUDDLE_API_TOKEN}" \
  'https://your-huddle.example/api/v1/calendar?from=2026-07-01&to=2026-07-31'
```

Run `npm test` for the calendar export and access integration tests.

## Repeats, receipts and price reports

- Use **Repeat** for timed or all-day events and reminders. A short month uses its last valid date for date-based repeats, and its last matching weekday for fifth-weekday repeats. The edit form lets you update or remove one occurrence, the rest of the series, or the whole series. Calendar feeds include recurring rules and exceptions.
- Open **Lists → Shopping → Manage stores** as the household owner to add, rename or archive stores. Store archival keeps shopping and price records. A store can be deleted after its references have been removed.
- The item editor links to an existing product or creates a new catalogue entry. Add a pack amount in grams, millilitres or items for standard-unit comparisons. Existing undated prices stay available in shopping, and dated history starts with manual observations or confirmed receipts.
- **Enter receipt** accepts JPEG, PNG and WebP photos up to 8 MB, or pasted text. Local photo scanning requires Tesseract with English language data on the app server. Review the date, product match, pack price and discount before saving. Searchable OCR text and photo bytes are used for processing. Confirmed line details and the image fingerprint are saved to the database.
- **Lists → Prices** shows dated observations, period comparisons, recent prices, a fixed basket and secondary spending summaries. Use the price-type filter to compare like-for-like observations. Products with missing baselines show insufficient history, and prices more than 28 days old are labelled stale.
- **Cards & Invite Lists** reuses the saved recipients and completion history. Annual lists look up completion by household year, so a new checklist appears on 1 January even if the server was offline. One-off lists keep their checks until reset manually.

### Optional OpenRouter

Local OCR and deterministic price reports work without OpenRouter. For an optional configured vision model and on-demand AI insights, set `OPENROUTER_API_KEY` and `HUDDLE_OCR_MODEL`, or supply `HUDDLE_OCR_ENCRYPTION_KEY` as a 64-digit hexadecimal key and enter the model and API key under **Scan settings**. Keep the encryption key in the deployment’s secret configuration alongside database backups. The model must support image input and structured responses for OCR. The connection test verifies the API key. An image or aggregated report is sent to OpenRouter only after the user chooses the external action and confirms it.

### Tests

Run `npm test` for the HTTP integration suite. To run the calendar browser regression check, install Playwright locally (`npm install --no-save playwright`) and run `npx playwright install chromium` followed by `node checks/calendar-browser.cjs`. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an installed Chromium binary.
