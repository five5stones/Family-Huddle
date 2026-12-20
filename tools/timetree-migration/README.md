# TimeTree migration tool

A temporary, standalone helper for moving TimeTree calendars into Family Huddle. It runs separately from the Family Huddle server and shares Family Huddle’s iCalendar parser to check import compatibility. Family Huddle also offers these steps under **Import calendar → Migrate from TimeTree**. See the [Docker setup](../../README.md#optional-timetree-migration) to enable the tool and direct export in your household.

## Run locally

From the repository root, with Node.js 24 or later:

```sh
node tools/timetree-migration/server.mjs
```

Open http://127.0.0.1:4317. You can load existing `.ics` files or try the included sample without installing anything else.

For direct TimeTree export, install the independent [TimeTree Exporter](https://github.com/eoleedi/TimeTree-Exporter) in a dedicated Python 3.11+ environment. On macOS or Linux:

```sh
python3 -m venv .migration-venv
.migration-venv/bin/python -m pip install 'timetree-exporter==1.0.0'
HUDDLE_MIGRATION_PYTHON="$PWD/.migration-venv/bin/python" node tools/timetree-migration/server.mjs
```

On Windows, create the same environment with `py -m venv .migration-venv`, install with `.migration-venv\Scripts\python.exe -m pip`, and set `HUDDLE_MIGRATION_PYTHON` to the full path to that executable. Run the Node command from the same terminal.

Open **Export directly from TimeTree**, enter a TimeTree email and password, and paste the calendar code or web address from your signed-in TimeTree calendar. The tool passes credentials through standard input to the local exporter, which authenticates with TimeTree through its unofficial web interface. The app doesn't save credentials or download folders. Temporary export files are removed after the export is read. Download an original copy if you want a backup.

If you use a Google or Apple sign-in without a TimeTree password, or the exporter stops working, open an `.ics` file obtained separately. TimeTree support lists data portability in its [privacy policy](https://timetreeapp.com/intl/en/terms/privacy?country=other).

## Review and import

1. Select the time zone used by your Family Huddle installation. The default is Europe/London.
2. Review events by status, title or group. Source labels provide the initial groups. Rename a group, or edit the group on an individual event. Repeated event IDs use the most recent sequence in the files, with the first match used when sequences are equal.
3. Edit titles, notes and dates. You can turn an overnight event into an all-day date range, or choose to keep only the first event of an unsupported recurring series. Check each change against your TimeTree calendar. Exclude entries you don't want to bring over.
4. Prepare the downloads. The tool produces a separate file per group and splits files at Family Huddle’s 1 MB and 2,000-event limits. Unresolved or excluded events appear in the downloadable review report.
5. In your Family Huddle household, open **Import calendar**, review each file, and choose its destination member or **Whole family**. Compare the next few weeks, school breaks, and several repeats before retiring TimeTree.

The exporter currently skips TimeTree’s built-in birthdays and memos. This workflow covers calendar entries. Comments, attachments and alarm behaviour aren't imported into Family Huddle by the current calendar importer. The sample contains common cases and examples requiring a deliberate repair.

The server listens on loopback and live TimeTree export is restricted to a same-origin localhost request. Pass `--offline` to disable sign-in entirely for an isolated demonstration.

## Tests

Run `node --test tools/timetree-migration/migration.test.mjs`. The tests use synthetic events and a fake export adapter. They do not sign in to a real TimeTree account.
