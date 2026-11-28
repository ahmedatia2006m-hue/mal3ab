# ملعب الشلة (Mal3ab El Shella)

Football match booking for pickup groups. Arabic only, RTL, Cairo font, Africa/Cairo time.
No payments, ratings, chat or maps. No paid services.

## Run

Needs Python 3.9+ only. No packages to install (SQLite is built in).

```bash
python3 server.py --seed     # first run with clearly-labeled demo data
python3 server.py            # normal run
```

Open http://localhost:8000 on your phone/computer (same Wi-Fi: use the computer's IP).
Options: `PORT=9000`, `HOST=127.0.0.1`, `MES_DB=/path/to/file.db`.
Run the tests: `python3 tests/test_api.py`

Login is a mock: enter phone + name, the 6-digit code is shown on screen.
Demo accounts (phone numbers, same mock login): owner `01000000001`, organizer `01000000002`,
players `01000000101` … `01000000114`. Demo rows are marked "تجريبي".

The 3D pitch loads three.js and the Cairo font from free CDNs (cdnjs, Google Fonts). Offline, or if
WebGL is unsupported, the match page shows the plain list automatically.

## How the minute job works

`logic.start_job_thread()` (started by `server.py`) wakes just after every minute and calls
`logic.run_job_once()`:

1. Matches whose registration opens within the next 5 minutes: notify each subscribed ("ذكّرني") user.
2. Matches starting in about 3 hours (a 30-minute window): notify each confirmed player.

Muted users get neither. "Registration confirmed" and "moved from waiting list" notifications are created
at the moment they happen (inside the registration / cancellation transaction), not by the job.
Every notification type is at most once per user per match: the table has `UNIQUE(user_id, match_id, type)`
and inserts use `INSERT OR IGNORE`, so the job is safe to run twice or after a restart.
Run it by hand: `python3 -c "import logic; print(logic.run_job_once())"`.

## Where to swap the notification stub

`logic.send_notification(db, user_id, match_id, type, body)` is the only place a notification leaves the
system. Today it saves an in-app row. To add WhatsApp/SMS/e-mail later, add the delivery call at the marked
`FUTURE` line in that function; nothing else changes.

## Notes

- First come, first served is enforced on the server: registration runs in one `BEGIN IMMEDIATE`
  transaction, so simultaneous taps can never exceed `max_players` (tested with 10 parallel taps).
- Phone numbers are sent to the browser only for the match organizer and the pitch owner of that match.
- There is no preferred-position field anywhere (five-a-side has no fixed positions).
- Player rows use first name (or nickname) and optional photo. Deleting an account removes its data.
- Pages are served by the same small server; match links look like `/#/m/<share_code>`.
