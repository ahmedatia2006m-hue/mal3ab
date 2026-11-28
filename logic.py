"""ملعب الشلة (Mal3ab El Shella) - business logic, database, reminder job, demo seed.

No third-party packages: Python standard library + SQLite only.
"""
import base64
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

CAIRO = ZoneInfo("Africa/Cairo")
BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("MES_DB", os.path.join(BASE, "mal3ab.db"))

SLOT_MINUTES = 60          # a blocked slot / a booking is treated as one hour
REMINDER_BEFORE_OPEN = 5   # minutes before registration opens
REMINDER_BEFORE_MATCH_H = 3
MAX_PLAYERS_LIMIT = 30

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  nickname TEXT,
  area TEXT,
  photo BLOB,
  photo_v INTEGER NOT NULL DEFAULT 0,
  is_organizer INTEGER NOT NULL DEFAULT 0,
  is_owner INTEGER NOT NULL DEFAULT 0,
  mute_reminders INTEGER NOT NULL DEFAULT 0,
  consent_at TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_codes(
  phone TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pitches(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT,
  hourly_price REAL NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS matches(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pitch_id INTEGER REFERENCES pitches(id) ON DELETE SET NULL,
  pitch_name TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  max_players INTEGER NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  registration_opens_at TEXT NOT NULL,
  share_code TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  owner_confirmed INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS registrations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('confirmed','waiting','cancelled')),
  created_at TEXT NOT NULL,
  UNIQUE(match_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_reg_match ON registrations(match_id, status, created_at, id);
CREATE TABLE IF NOT EXISTS subscriptions(
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(match_id, user_id)
);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  body TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  read_at TEXT,
  UNIQUE(user_id, match_id, type)
);
CREATE TABLE IF NOT EXISTS blocks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pitch_id INTEGER NOT NULL REFERENCES pitches(id) ON DELETE CASCADE,
  starts_at TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0
);
"""


class ApiError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


# ---------------------------------------------------------------- database
def connect():
    db = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA busy_timeout=15000")
    return db


def init_db():
    db = connect()
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(SCHEMA)
    db.close()


# ------------------------------------------------------------------- time
def now_utc():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def parse_iso(s):
    return datetime.strptime(s.replace("Z", "+0000"), "%Y-%m-%dT%H:%M:%S.%f%z") if "." in s \
        else datetime.strptime(s.replace("Z", "+0000"), "%Y-%m-%dT%H:%M:%S%z")


def cairo_to_utc(date_s, time_s):
    """'2026-12-03', '21:00' (Cairo wall clock) -> aware UTC datetime."""
    try:
        d = datetime.strptime(f"{date_s} {time_s}", "%Y-%m-%d %H:%M")
    except (TypeError, ValueError):
        raise ApiError(400, "bad_datetime", "التاريخ أو الساعة مش مظبوطين.")
    return d.replace(tzinfo=CAIRO).astimezone(timezone.utc)


def to_cairo(dt):
    return dt.astimezone(CAIRO)


DAYS = ["الاتنين", "التلات", "الأربع", "الخميس", "الجمعة", "السبت", "الحد"]
MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس",
          "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"]


def day_name(dt):
    return DAYS[to_cairo(dt).weekday()]


def ar_time(dt):
    c = to_cairo(dt)
    h = c.hour % 12 or 12
    suffix = "م" if c.hour >= 12 else "ص"
    return f"{h}:{c.minute:02d} {suffix}" if c.minute else f"{h} {suffix}"


def ar_date(dt):
    c = to_cairo(dt)
    return f"{DAYS[c.weekday()]} {c.day} {MONTHS[c.month - 1]}"


# ---------------------------------------------------------------- helpers
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def norm_phone(s):
    d = re.sub(r"\D", "", str(s or "").translate(AR_DIGITS))
    if d.startswith("0020"):
        d = "0" + d[4:]
    elif d.startswith("20") and len(d) == 12:
        d = "0" + d[2:]
    if not re.fullmatch(r"01[0125]\d{8}", d):
        raise ApiError(400, "invalid_phone", "رقم الموبايل مش صحيح. اكتبه كده: 01012345678")
    return d


def clean_text(s, maxlen, required=False, label="الحقل"):
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    if required and not s:
        raise ApiError(400, "required", f"{label} مطلوب.")
    return s[:maxlen]


def first_name(name):
    return (name or "").strip().split(" ")[0] if (name or "").strip() else ""


def display_name(u):
    return (u["nickname"] or "").strip() or first_name(u["name"])


def new_code(db, n=6):
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    while True:
        c = "".join(secrets.choice(alphabet) for _ in range(n))
        if not db.execute("SELECT 1 FROM matches WHERE share_code=?", (c,)).fetchone():
            return c


# -------------------------------------------------------------- notification
def send_notification(db, user_id, match_id, ntype, body):
    """The ONE place a notification leaves the system.

    Today it only saves an in-app notification. To add WhatsApp / SMS / e-mail later,
    keep this signature and add the delivery call below (after the insert succeeds).
    The UNIQUE(user_id, match_id, type) constraint guarantees at-most-once per type.
    Returns True if a new notification was created.
    """
    cur = db.execute(
        "INSERT OR IGNORE INTO notifications(user_id, match_id, type, body, sent_at) VALUES(?,?,?,?,?)",
        (user_id, match_id, ntype, body, iso(now_utc())),
    )
    created = cur.rowcount == 1
    # >>> FUTURE: if created: whatsapp.send(user_phone, body)   (swap here, nowhere else)
    return created


def match_label(m):
    s = parse_iso(m["starts_at"])
    return f"ماتش {day_name(s)} {ar_time(s)}"


# ----------------------------------------------------------------- matches
def match_state(m, confirmed, now):
    if m["status"] == "cancelled":
        return "cancelled"
    if now < parse_iso(m["registration_opens_at"]):
        return "not_open"
    if confirmed >= m["max_players"]:
        return "full"
    return "open"


def counts(db, match_id):
    r = db.execute(
        "SELECT SUM(status='confirmed') c, SUM(status='waiting') w FROM registrations WHERE match_id=?",
        (match_id,),
    ).fetchone()
    return (r["c"] or 0), (r["w"] or 0)


def get_match_by_code(db, code):
    m = db.execute("SELECT * FROM matches WHERE share_code=?", (str(code).lower(),)).fetchone()
    if not m:
        raise ApiError(404, "not_found", "الماتش ده مش موجود.")
    return m


def pitch_owner_id(db, m):
    if not m["pitch_id"]:
        return None
    r = db.execute("SELECT owner_id FROM pitches WHERE id=?", (m["pitch_id"],)).fetchone()
    return r["owner_id"] if r else None


def match_card(db, m, uid, now):
    c, w = counts(db, m["id"])
    mine = db.execute("SELECT status FROM registrations WHERE match_id=? AND user_id=?", (m["id"], uid)).fetchone()
    return {
        "code": m["share_code"], "pitch_name": m["pitch_name"], "starts_at": m["starts_at"],
        "registration_opens_at": m["registration_opens_at"], "max_players": m["max_players"],
        "price": m["price"], "confirmed": c, "waiting": w,
        "state": match_state(m, c, now), "my_status": mine["status"] if mine else None,
        "is_demo": bool(m["is_demo"]),
    }


def player_row(u, with_phone, my_id):
    d = {
        "user_id": u["user_id"], "name": display_name(u), "has_photo": bool(u["photo_v"]),
        "photo_v": u["photo_v"], "is_me": u["user_id"] == my_id,
    }
    if with_phone:
        d["phone"] = u["phone"]
    return d


def match_view(db, m, viewer):
    now = now_utc()
    uid = viewer["id"] if viewer else None
    owner_id = pitch_owner_id(db, m)
    is_org = uid == m["organizer_id"]
    is_owner = uid is not None and uid == owner_id
    see_phone = is_org or is_owner
    rows = db.execute(
        """SELECT r.status, r.created_at, u.id user_id, u.name, u.nickname, u.phone, u.photo_v
           FROM registrations r JOIN users u ON u.id=r.user_id
           WHERE r.match_id=? AND r.status IN ('confirmed','waiting') ORDER BY r.created_at, r.id""",
        (m["id"],),
    ).fetchall()
    confirmed = [player_row(r, see_phone, uid) for r in rows if r["status"] == "confirmed"]
    waiting = [player_row(r, see_phone, uid) for r in rows if r["status"] == "waiting"]
    my_status, my_pos = None, None
    for i, p in enumerate(waiting):
        if p["is_me"]:
            my_status, my_pos = "waiting", i + 1
    if any(p["is_me"] for p in confirmed):
        my_status = "confirmed"
    org = db.execute("SELECT name, nickname, phone FROM users WHERE id=?", (m["organizer_id"],)).fetchone()
    sub = db.execute("SELECT 1 FROM subscriptions WHERE match_id=? AND user_id=?", (m["id"], uid)).fetchone()
    pitch = db.execute("SELECT name, address FROM pitches WHERE id=?", (m["pitch_id"],)).fetchone() if m["pitch_id"] else None
    out = {
        "server_now": iso(now),
        "code": m["share_code"], "pitch_name": m["pitch_name"],
        "pitch_address": pitch["address"] if pitch else None,
        "starts_at": m["starts_at"], "registration_opens_at": m["registration_opens_at"],
        "max_players": m["max_players"], "price": m["price"], "status": m["status"],
        "owner_confirmed": bool(m["owner_confirmed"]), "is_demo": bool(m["is_demo"]),
        "organizer_name": display_name(org) if org else "",
        "confirmed_count": len(confirmed), "waiting_count": len(waiting),
        "spots_left": max(0, m["max_players"] - len(confirmed)),
        "state": match_state(m, len(confirmed), now),
        "confirmed": confirmed, "waiting": waiting,
        "my_status": my_status, "my_waiting_pos": my_pos,
        "subscribed": bool(sub), "is_organizer": is_org, "is_pitch_owner": is_owner,
    }
    if see_phone and org:
        out["organizer_phone"] = org["phone"]
    return out


def create_match(db, user, data):
    if not user["is_organizer"]:
        raise ApiError(403, "not_organizer", "لازم تفعّل حساب منظم من صفحة حسابي الأول.")
    pitch_id = data.get("pitch_id")
    pitch_name = clean_text(data.get("pitch_name"), 60)
    if pitch_id:
        p = db.execute("SELECT * FROM pitches WHERE id=?", (pitch_id,)).fetchone()
        if not p:
            raise ApiError(400, "bad_pitch", "الملعب ده مش موجود.")
        pitch_name = p["name"]
    elif not pitch_name:
        raise ApiError(400, "required", "اكتب اسم الملعب أو اختار واحد من القايمة.")
    starts = cairo_to_utc(data.get("date"), data.get("time"))
    opens = cairo_to_utc(data.get("opens_date"), data.get("opens_time"))
    try:
        maxp = int(data.get("max_players"))
        price = float(data.get("price") or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "bad_number", "العدد أو السعر مش مظبوط.")
    if not 2 <= maxp <= MAX_PLAYERS_LIMIT:
        raise ApiError(400, "bad_max", f"عدد اللاعبين لازم يكون من 2 لـ {MAX_PLAYERS_LIMIT}.")
    if not 0 <= price <= 100000:
        raise ApiError(400, "bad_price", "السعر مش مظبوط.")
    if starts <= now_utc():
        raise ApiError(400, "past", "ميعاد الماتش لازم يكون في المستقبل.")
    if opens >= starts:
        raise ApiError(400, "bad_opens", "فتح التسجيل لازم يكون قبل ميعاد الماتش.")
    if pitch_id:
        slot_start = starts.replace(minute=0, second=0, microsecond=0)
        for b in db.execute("SELECT starts_at FROM blocks WHERE pitch_id=?", (pitch_id,)).fetchall():
            bs = parse_iso(b["starts_at"])
            if bs <= starts < bs + timedelta(minutes=SLOT_MINUTES) or starts <= bs < starts + timedelta(minutes=SLOT_MINUTES):
                raise ApiError(409, "blocked", "الساعة دي مقفولة في الملعب ده. اختار ميعاد تاني.")
    code = new_code(db)
    cur = db.execute(
        """INSERT INTO matches(organizer_id, pitch_id, pitch_name, starts_at, max_players, price,
                               registration_opens_at, share_code, created_at)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        (user["id"], pitch_id or None, pitch_name, iso(starts), maxp, price, iso(opens), code, iso(now_utc())),
    )
    return db.execute("SELECT * FROM matches WHERE id=?", (cur.lastrowid,)).fetchone()


def repeat_match(db, user, m):
    """Same match one week later, in Cairo wall-clock time (so DST never shifts it)."""
    def plus_week(s):
        c = to_cairo(parse_iso(s)).replace(tzinfo=None) + timedelta(days=7)
        return c.replace(tzinfo=CAIRO).astimezone(timezone.utc)
    starts, opens = plus_week(m["starts_at"]), plus_week(m["registration_opens_at"])
    code = new_code(db)
    cur = db.execute(
        """INSERT INTO matches(organizer_id, pitch_id, pitch_name, starts_at, max_players, price,
                               registration_opens_at, share_code, created_at)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        (m["organizer_id"], m["pitch_id"], m["pitch_name"], iso(starts), m["max_players"], m["price"],
         iso(opens), code, iso(now_utc())),
    )
    return db.execute("SELECT * FROM matches WHERE id=?", (cur.lastrowid,)).fetchone()


# ----------------------------------------------------- registration (atomic)
def _promote_waiting(db, m):
    """Caller holds the write lock. Fill free confirmed spots from the waiting list, oldest first."""
    while True:
        c, _ = counts(db, m["id"])
        if c >= m["max_players"]:
            return
        nxt = db.execute(
            "SELECT id, user_id FROM registrations WHERE match_id=? AND status='waiting' ORDER BY created_at, id LIMIT 1",
            (m["id"],),
        ).fetchone()
        if not nxt:
            return
        db.execute("UPDATE registrations SET status='confirmed' WHERE id=?", (nxt["id"],))
        send_notification(db, nxt["user_id"], m["id"], "promoted",
                          f"خبر حلو! اتنقلت من قايمة الانتظار وبقيت مؤكد في {match_label(m)} في {m['pitch_name']}.")


def register(db, code, user):
    """First come, first served. BEGIN IMMEDIATE takes SQLite's single write lock, so the count
    check and the insert are one atomic step: two simultaneous taps can never exceed max_players."""
    db.execute("BEGIN IMMEDIATE")
    try:
        m = get_match_by_code(db, code)
        now = now_utc()
        if m["status"] == "cancelled":
            raise ApiError(409, "cancelled", "الماتش ده اتلغى.")
        if now < parse_iso(m["registration_opens_at"]):
            raise ApiError(409, "not_open", "التسجيل لسه مفتحش.")
        if now >= parse_iso(m["starts_at"]):
            raise ApiError(409, "started", "الماتش ده بدأ خلاص.")
        ex = db.execute("SELECT * FROM registrations WHERE match_id=? AND user_id=?", (m["id"], user["id"])).fetchone()
        if ex and ex["status"] in ("confirmed", "waiting"):
            db.execute("COMMIT")
            return ex["status"]
        c, _ = counts(db, m["id"])
        status = "confirmed" if c < m["max_players"] else "waiting"
        stamp = iso(now)
        if ex:
            db.execute("UPDATE registrations SET status=?, created_at=? WHERE id=?", (status, stamp, ex["id"]))
        else:
            db.execute("INSERT INTO registrations(match_id, user_id, status, created_at) VALUES(?,?,?,?)",
                       (m["id"], user["id"], status, stamp))
        if status == "confirmed":
            send_notification(db, user["id"], m["id"], "reg_confirmed",
                              f"تم تأكيد تسجيلك في {match_label(m)} في {m['pitch_name']}. نشوفك هناك!")
        db.execute("COMMIT")
        return status
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise


def drop_player(db, code, user_id):
    """Cancel a registration (by the player, or removal by the organizer) and promote the next waiting player."""
    db.execute("BEGIN IMMEDIATE")
    try:
        m = get_match_by_code(db, code)
        ex = db.execute("SELECT * FROM registrations WHERE match_id=? AND user_id=?", (m["id"], user_id)).fetchone()
        if not ex or ex["status"] == "cancelled":
            raise ApiError(404, "not_registered", "مفيش تسجيل للاعب ده.")
        db.execute("UPDATE registrations SET status='cancelled' WHERE id=?", (ex["id"],))
        if ex["status"] == "confirmed":
            _promote_waiting(db, m)
        db.execute("COMMIT")
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise


# ------------------------------------------------------------- reminder job
def run_job_once(now=None):
    """Runs every minute. Idempotent: the UNIQUE(user_id, match_id, type) rule makes repeats harmless."""
    now = now or now_utc()
    db = connect()
    sent = 0
    try:
        # 1) registration opens in <= 5 minutes -> notify subscribers
        rows = db.execute(
            """SELECT m.*, s.user_id uid FROM matches m
               JOIN subscriptions s ON s.match_id=m.id JOIN users u ON u.id=s.user_id
               WHERE m.status='active' AND u.mute_reminders=0
                 AND m.registration_opens_at > ? AND m.registration_opens_at <= ?""",
            (iso(now), iso(now + timedelta(minutes=REMINDER_BEFORE_OPEN))),
        ).fetchall()
        for r in rows:
            s = parse_iso(r["starts_at"])
            body = (f"التسجيل في ماتش {day_name(s)} {ar_time(s)} هيفتح كمان {REMINDER_BEFORE_OPEN} دقايق. "
                    f"ادخل دلوقتي")
            sent += send_notification(db, r["uid"], r["id"], "reg_reminder", body)
        # 2) match starts in about 3 hours (30-minute grace so late joiners are not spammed) -> confirmed players
        lo = now + timedelta(hours=REMINDER_BEFORE_MATCH_H) - timedelta(minutes=30)
        hi = now + timedelta(hours=REMINDER_BEFORE_MATCH_H)
        rows = db.execute(
            """SELECT m.*, r.user_id uid FROM matches m
               JOIN registrations r ON r.match_id=m.id AND r.status='confirmed'
               JOIN users u ON u.id=r.user_id
               WHERE m.status='active' AND u.mute_reminders=0
                 AND m.starts_at > ? AND m.starts_at <= ?""",
            (iso(lo), iso(hi)),
        ).fetchall()
        for r in rows:
            body = f"{match_label(r)} في {r['pitch_name']} هيبدأ كمان {REMINDER_BEFORE_MATCH_H} ساعات. متتأخرش!"
            sent += send_notification(db, r["uid"], r["id"], "match_3h", body)
        # housekeeping: forget old sessions' login codes
        db.execute("DELETE FROM login_codes WHERE expires_at < ?", (iso(now),))
    finally:
        db.close()
    return sent


def start_job_thread():
    def loop():
        while True:
            time.sleep(60 - (time.time() % 60) + 0.5)  # wake just after each minute starts
            try:
                run_job_once()
            except Exception as e:  # never let the job die
                print("job error:", e, flush=True)
    t = threading.Thread(target=loop, daemon=True, name="minute-job")
    t.start()
    return t


# ---------------------------------------------------------------- demo seed
def seed_demo():
    """Creates clearly-flagged demo data (is_demo=1). Safe to run twice."""
    db = connect()
    if db.execute("SELECT 1 FROM users WHERE is_demo=1").fetchone():
        db.close()
        return False
    now = now_utc()
    stamp = iso(now)

    def user(phone, name, nick=None, org=0, owner=0, area="تجريبي"):
        cur = db.execute(
            "INSERT INTO users(phone,name,nickname,area,is_organizer,is_owner,consent_at,is_demo,created_at) VALUES(?,?,?,?,?,?,?,1,?)",
            (phone, name, nick, area, org, owner, stamp, stamp))
        return cur.lastrowid

    owner = user("01000000001", "سيد صاحب الملعب", None, 0, 1)
    organizer = user("01000000002", "هاني المنظم", "كابتن هاني", 1, 0)
    names = [("أحمد", None), ("محمد", "ميدو"), ("كريم", None), ("يوسف", "الوحش"), ("مصطفى", None),
             ("عمر", None), ("حسن", "زيزو"), ("طارق", None), ("إسلام", None), ("محمود", "مودي"),
             ("علي", None), ("إبراهيم", None), ("ياسر", None), ("خالد", None)]
    players = [user(f"010000001{i + 1:02d}", f"{n} تجريبي", nick) for i, (n, nick) in enumerate(names)]

    def pitch(name, price):
        return db.execute("INSERT INTO pitches(owner_id,name,address,hourly_price,is_demo) VALUES(?,?,?,?,1)",
                          (owner, name, "عنوان تجريبي", price)).lastrowid

    star, hope = pitch("ملعب النجمة (تجريبي)", 300), pitch("ملعب الأمل (تجريبي)", 250)

    def at(days, hour, minute=0):
        c = to_cairo(now).replace(hour=hour, minute=minute, second=0, microsecond=0, tzinfo=None) + timedelta(days=days)
        return c.replace(tzinfo=CAIRO).astimezone(timezone.utc)

    def match(pitch_id, pname, starts, opens, maxp=10, price=50, confirmed=False):
        return db.execute(
            """INSERT INTO matches(organizer_id,pitch_id,pitch_name,starts_at,max_players,price,registration_opens_at,
                                   share_code,owner_confirmed,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,1,?)""",
            (organizer, pitch_id, pname, iso(starts), maxp, price, iso(opens), new_code(db), int(confirmed), stamp)).lastrowid

    def reg(mid, uid, status, minutes_ago):
        db.execute("INSERT INTO registrations(match_id,user_id,status,created_at) VALUES(?,?,?,?)",
                   (mid, uid, status, iso(now - timedelta(minutes=minutes_ago))))

    m1 = match(star, "ملعب النجمة (تجريبي)", at(2, 21), now - timedelta(hours=20))           # open
    for i in range(6):
        reg(m1, players[i], "confirmed", 600 - i * 20)
    m2 = match(hope, "ملعب الأمل (تجريبي)", at(3, 20), now - timedelta(hours=40), confirmed=True)  # full + waiting
    for i in range(10):
        reg(m2, players[i], "confirmed", 2000 - i * 10)
    for j, i in enumerate(range(10, 14)):
        reg(m2, players[i], "waiting", 1000 - j * 10)
    m3 = match(star, "ملعب النجمة (تجريبي)", at(5, 21), now + timedelta(hours=26))              # not open yet
    for i in range(3):
        db.execute("INSERT INTO subscriptions(match_id,user_id) VALUES(?,?)", (m3, players[i]))
    db.close()
    return True
