# Family Huddle

Family Huddle is a household calendar with a wall-style month view, member colours, a display-only kiosk view, and a year view for planning holidays.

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
- Set each member's name and colour from the **Family members** controls. Choosing a person in the sidebar shows their entries and entries for the whole family.
- Open **Holiday planner** for the year view. Choose a date, pick a one- or two-week preset or set the last day directly, then choose the people involved. Drag the strip by its handle to shift the entire block. The edit form provides an exact-date option for keyboard use and for moving a holiday to another year.
- Open `/kiosk` in a browser or dashboard web view. It uses the household session, refreshes every 30 seconds, and hides editing controls. This version provides a standalone kiosk page. Cross-origin embedding is disabled.

## Calendar clients and assistants

**Calendar access** lets you download a calendar snapshot or create a revocable credential. The optional person scope includes entries for that person and whole-family entries. Credentials are shown once. Create a new credential if one is lost.

- **Private feed**. Paste the generated HTTPS URL into the subscribing app's calendar settings. The client decides when it refreshes. The feed publishes reminders and holidays as free, all-day calendar entries. A standalone, reachable deployment is needed for outside services like Fastmail or IONOS to reach the feed. This is a one-way subscription.
- **Read-only API**. Send a Bearer token to `GET /api/v1/calendar`. Optional `from` and `to` query parameters accept inclusive `YYYY-MM-DD` values and match overlapping entries. The JSON response contains `timezone`, `members` and `entries`. Each entry has a `kind` of `event`, `reminder` or `holiday`. A holiday's `endDate` is inclusive. Events have household-local `time` and `endTime`. The API token only grants access to this read endpoint.

```sh
curl -H "Authorization: Bearer ${HUDDLE_API_TOKEN}" \
  'https://your-huddle.example/api/v1/calendar?from=2026-07-01&to=2026-07-31'
```

Run `npm test` for the calendar export and access integration tests.
