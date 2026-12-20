# Family Huddle for Android

Family Huddle for Android runs the existing self-hosted site in an HTTPS-only Android WebView. The phone supplies the server's origin at setup. This works for households on different domains without a separate APK or Digital Asset Links for each. Website updates are served immediately by the existing Docker app. Native changes require an APK update. The wrapper uses Android System WebView, opens user-tapped external links in their system apps, and uses the system file and camera chooser for uploads. There is no JavaScript bridge or Google Play Services dependency. Use an up-to-date WebView provider and a launcher that supports standard Android App Widgets.

## Deploy the server first

Back up your installation, then deploy this revision with your normal [Docker update command](../README.md#data-updates-and-backups). Keep your existing data volume and HTTPS setup. The migration adds two SQLite tables for device approvals and linked devices. Existing calendar and list records are preserved. An older server can use the same database if you roll back, but the Android widgets require the new API. A restore removes sessions and therefore revokes the linked widget credentials as well.

## Install and connect

1. Install the APK on Android 10 or later. Open the download and allow installation from that source when prompted. You can also run `adb install -r family-huddle.apk` from a development computer.
2. Open **Family Huddle**, enter your server's HTTPS address, such as `https://huddle.example.org`, and choose **Save server**. The app then opens your Family Huddle calendar.
3. Long-press an empty part of the Android home screen and choose **Widgets → Family Huddle**. Pick a widget to place it. You can also use the widget’s reconfigure control to change its filters on launchers that offer it.
4. To connect widgets to your account, tap **Connect Family Huddle** on a widget or long-press the Family Huddle app icon and pick **Widget setup**. Choose **Sign in and approve widgets**, then **Approve device** on the Family Huddle page. Tap **Back to widget setup** and choose **Finish connection** within five minutes of approval.

Each widget can be resized. The calendar is best at full width, and the prices widget shows product and basket details at larger sizes. The compact calendar agenda is optional. Month-grid mode is not included in this version.

| Widget | Available in this build |
| --- | --- |
| Family calendar | Seven-day grid, overlapping holiday lanes, weekly paging, Today, Refresh now, date and event links, quick add, optional Sunday start and member filter |
| Shopping list | List and store filters, remaining count, quantity, purchase checkboxes, completed items from the current trolley window and add-item shortcut |
| Family tasks | Existing calendar reminders, overdue and upcoming dates, assignee filter, completion for individual repeated occurrences, optional completed reminders and add-task shortcut |
| Shopping prices | Recorded weekly receipt totals compared with the same days last week, comparable regular-price changes from the last 30 days and fixed-basket coverage. Larger sizes show more detail. |

Tasks use the existing reminder records, which have dates and assignees. This version has no separate task priority or task due-time fields. Price summaries come from the existing backend. Missing receipt totals and unavailable price comparisons are shown as empty states. Widget checks require an online confirmation. Android schedules background refresh at roughly 30-minute intervals by default, with 15- and 60-minute options. Cached data is marked when stale, is encrypted with an Android Keystore key, and expires after 24 hours. Choose **Hide names** or **Hide prices** in the widget settings if others can see your Android home screen.

Device access is scoped to widget reads and explicit shopping/reminder completion. The approval exchanges a short-lived, single-use challenge for a device credential. It expires within 30 days or when its linked web session expires, whichever comes first. Use **Security → Linked Android devices** on the website to revoke one. A web sign-out revokes its paired credentials. Native disconnection clears local widget data and pending work immediately. A device revoked elsewhere clears its cached data when it next reaches the server.

## Build

Install JDK 21, the command-line Android SDK and platform-tools, then run:

```sh
sdkmanager 'platforms;android-36' 'build-tools;35.0.0'
cd android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk` from the repository root. The **Android widgets** GitHub Actions workflow runs the Node regression suite, Android lint and Android unit tests, and builds the APK. A manual workflow run also saves the debug APK as an Actions artifact. Files from the workflow follow the repository's Actions visibility.

For a stable sideload build, store a release keystore outside the repository and provide these settings securely to Gradle: `HUDDLE_ANDROID_KEYSTORE` (absolute path), `HUDDLE_ANDROID_STORE_PASSWORD`, `HUDDLE_ANDROID_KEY_ALIAS`, and `HUDDLE_ANDROID_KEY_PASSWORD`. Run `./gradlew :app:assembleRelease`. Keep the same key and application ID and increment `versionCode` and `versionName` for updates. Debug APKs signed by different builders will generally require an uninstall before switching signing keys. Uninstalling removes local device settings and widgets. Your household data stays on the server.

## Widget API, version 1

The API lives under `/api/v1/widgets`. All responses use `Cache-Control: no-store`. The server hosts one household. The browser session determines which user approves a device, and API requests cannot name a different household.

| Endpoint | Authentication and data |
| --- | --- |
| `POST /pair/approve` | Signed-in web session and explicit consent. Accepts the SHA-256 hex digest of a randomly generated device verifier. |
| `POST /pair/exchange` | Rate-limited. Accepts the matching verifier once and returns a bearer token with expiry and username. |
| `GET /devices`, `DELETE /devices/:id` | Signed-in web session, scoped to that account. Lists or revokes paired device IDs. |
| `GET /profile` | Bearer credential. Returns timezone, household date and filter options. |
| `GET /calendar?from=YYYY-MM-DD&to=YYYY-MM-DD&member=…` | Bearer credential. Inclusive range up to 42 days, bounded to 600 occurrences with a truncation flag. Records have stable IDs, colours, dates, and optional recurrence IDs. |
| `GET /shopping?list=…&store=…&done=1` | Bearer credential. Outstanding count and bounded shopping rows with quantity, store and version. |
| `GET /tasks?member=…` | Bearer credential. First 80 reminders, incomplete first. Expands recurring overdue reminders up to 90 days back and upcoming reminders through 14 days ahead. Older one-off reminders are included. |
| `GET /prices?store=…` | Bearer credential. Recorded spending in pence, regular-price changes, and matched fixed-basket comparisons. Missing values are null or omitted. |
| `PATCH /shopping/:list/:item`, `PATCH /tasks/:id` | Bearer credential. Accepts explicit `checked`, previous state and record `version`. Recurring reminders require their original `occurrence` date. Stale writes return a conflict. |
| `DELETE /disconnect` | Revokes the current bearer credential. |
