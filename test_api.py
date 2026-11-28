"""End-to-end test. Run:  python3 tests/test_api.py   (starts its own server on a temp database)"""
import http.cookiejar
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = tempfile.mkdtemp()
PORT = 8765
os.environ["MES_DB"] = os.path.join(TMP, "t.db")
sys.path.insert(0, ROOT)
import logic as L  # noqa: E402

proc = subprocess.Popen([sys.executable, os.path.join(ROOT, "server.py")],
                        env={**os.environ, "PORT": str(PORT), "HOST": "127.0.0.1"}, stdout=subprocess.DEVNULL)
time.sleep(1.2)
BASE = f"http://127.0.0.1:{PORT}"
fails = []


def check(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  {extra}" if extra and not cond else ""))
    if not cond:
        fails.append(name)


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(BASE + path, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with self.op.open(req) as r:
                return r.status, json.loads(r.read().decode() or "null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or "null")

    def login(self, phone, name, **flags):
        s, r = self.call("POST", "/api/auth/request", {"phone": phone, "name": name})
        assert s == 200, r
        s, r = self.call("POST", "/api/auth/verify", {"phone": phone, "code": r["mock_code"], "name": name, "consent": True, **flags})
        assert s == 200, r
        return r


def cairo(dt):
    c = L.to_cairo(dt)
    return c.strftime("%Y-%m-%d"), c.strftime("%H:%M")


try:
    # --- auth
    c = Client()
    check("unauthenticated is rejected", c.call("GET", "/api/home")[0] == 401)
    s, r = c.call("POST", "/api/auth/request", {"phone": "123", "name": "x"})
    check("bad phone rejected", s == 400)
    s, r = c.call("POST", "/api/auth/request", {"phone": "01011112222", "name": "أحمد علي"})
    s2, r2 = c.call("POST", "/api/auth/verify", {"phone": "01011112222", "code": "000000", "name": "أحمد علي", "consent": True})
    check("wrong code rejected", s2 == 400 and len(r["mock_code"]) == 6)

    owner, org = Client(), Client()
    owner.login("01077770001", "سيد", owner=True)
    org.login("01077770002", "هاني", organizer=True)
    s, r = owner.call("POST", "/api/pitches", {"name": "ملعب النجمة", "address": "هنا", "hourly_price": 300})
    pid = r["id"]
    check("owner adds pitch", s == 200)
    s, r = Client().call("POST", "/api/pitches", {"name": "x"})
    check("pitch add needs login", s == 401)

    now = L.now_utc()
    d, t = cairo(now + timedelta(days=1))
    od, ot = cairo(now - timedelta(minutes=2))
    s, r = org.call("POST", "/api/matches", {"pitch_id": pid, "date": d, "time": t, "max_players": 3, "price": 50,
                                              "opens_date": od, "opens_time": ot})
    check("organizer creates match", s == 200, r)
    code = r["code"]

    # not-yet-open match
    fd, ft = cairo(now + timedelta(days=2))
    ld, lt = cairo(now + timedelta(hours=5))
    s, r = org.call("POST", "/api/matches", {"pitch_name": "ملعب حر", "date": fd, "time": ft, "max_players": 4, "price": 0,
                                              "opens_date": ld, "opens_time": lt})
    future = r["code"]
    pl = Client(); pl.login("01055550000", "لاعب")
    s, r = pl.call("POST", f"/api/matches/{future}/register")
    check("register before opening is blocked by server", s == 409 and r["error"] == "not_open")

    # --- concurrency: 10 people tap at once, max 3
    players = []
    for i in range(10):
        p = Client(); p.login(f"010111100{i:02d}", f"لاعب{i}")
        players.append(p)
    results = [None] * 10

    def tap(i):
        results[i] = players[i].call("POST", f"/api/matches/{code}/register")

    ths = [threading.Thread(target=tap, args=(i,)) for i in range(10)]
    [t.start() for t in ths]; [t.join() for t in ths]
    st = [r[1]["status"] for r in results if r[0] == 200]
    check("all 10 taps answered", len(st) == 10, str(results))
    check("exactly max_players confirmed under simultaneous taps", st.count("confirmed") == 3, str(st.count("confirmed")))
    check("the rest are waiting", st.count("waiting") == 7)
    db = L.connect()
    mid = db.execute("SELECT id FROM matches WHERE share_code=?", (code,)).fetchone()["id"]
    check("database agrees (3 confirmed)", db.execute("SELECT COUNT(*) n FROM registrations WHERE match_id=? AND status='confirmed'", (mid,)).fetchone()["n"] == 3)

    # double tap is idempotent
    confirmed_idx = [i for i, r in enumerate(results) if r[1]["status"] == "confirmed"]
    waiting_order = [r["user_id"] for r in players[0].call("GET", f"/api/matches/{code}")[1]["waiting"]]
    s, r = players[confirmed_idx[0]].call("POST", f"/api/matches/{code}/register")
    check("double register is harmless", s == 200 and r["status"] == "confirmed")

    # --- privacy
    v = players[0].call("GET", f"/api/matches/{code}")[1]
    leaked = any("phone" in p for p in v["confirmed"] + v["waiting"]) or "organizer_phone" in v
    check("players never see phone numbers", not leaked)
    vo = org.call("GET", f"/api/matches/{code}")[1]
    check("organizer sees phone numbers", all("phone" in p for p in vo["confirmed"] + vo["waiting"]) and "organizer_phone" in vo)
    vw = owner.call("GET", f"/api/matches/{code}")[1]
    check("pitch owner sees phone numbers", all("phone" in p for p in vw["confirmed"]) and vw["is_pitch_owner"])
    check("display uses first name only", all(" " not in p["name"] for p in vo["confirmed"]))

    # --- cancel -> promote first waiting, notification once
    canc = players[confirmed_idx[0]]
    canc.call("POST", f"/api/matches/{code}/cancel")
    v = org.call("GET", f"/api/matches/{code}")[1]
    check("still exactly 3 confirmed after cancel", v["confirmed_count"] == 3 and v["waiting_count"] == 6)
    promoted_uid = [p for p in v["confirmed"] if p["user_id"] == waiting_order[0]]
    check("first waiting person was promoted", len(promoted_uid) == 1)
    n = db.execute("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND match_id=? AND type='promoted'", (waiting_order[0], mid)).fetchone()["n"]
    check("promotion notification created once", n == 1)
    # organizer removes a confirmed player -> promote again
    rem = v["confirmed"][0]["user_id"]
    org.call("POST", f"/api/matches/{code}/remove", {"user_id": rem})
    v2 = org.call("GET", f"/api/matches/{code}")[1]
    check("organizer removal promotes next", v2["confirmed_count"] == 3 and v2["waiting_count"] == 5 and all(p["user_id"] != rem for p in v2["confirmed"]))
    s, _ = players[1].call("POST", f"/api/matches/{code}/remove", {"user_id": rem})
    check("non-organizer cannot remove players", s == 403)
    # re-register after cancel goes to the back of the line
    canc.call("POST", f"/api/matches/{code}/register")
    v3 = org.call("GET", f"/api/matches/{code}")[1]
    check("re-registering joins end of waiting list", v3["waiting"][-1]["user_id"] == [p for p in [canc.call('GET', '/api/me')[1]] ][0]["id"])

    # --- reminders job + at-most-once
    pl.call("POST", f"/api/matches/{future}/subscribe", {"on": True})
    fm = db.execute("SELECT id FROM matches WHERE share_code=?", (future,)).fetchone()["id"]
    db.execute("UPDATE matches SET registration_opens_at=? WHERE id=?", (L.iso(L.now_utc() + timedelta(minutes=4)), fm))
    sent1 = L.run_job_once()
    sent2 = L.run_job_once()
    nrow = db.execute("SELECT body FROM notifications WHERE match_id=? AND type='reg_reminder'", (fm,)).fetchall()
    check("5-minute reminder sent once to subscriber", sent1 == 1 and sent2 == 0 and len(nrow) == 1, f"{sent1},{sent2}")
    check("reminder text matches spec", "هيفتح كمان 5 دقايق" in nrow[0]["body"] and "ادخل دلوقتي" in nrow[0]["body"], nrow[0]["body"])
    # not sent when opening is more than 5 minutes away, or user muted
    db.execute("DELETE FROM notifications WHERE match_id=?", (fm,))
    db.execute("UPDATE matches SET registration_opens_at=? WHERE id=?", (L.iso(L.now_utc() + timedelta(minutes=8)), fm))
    check("no reminder when opening is 8 minutes away", L.run_job_once() == 0)
    db.execute("UPDATE matches SET registration_opens_at=? WHERE id=?", (L.iso(L.now_utc() + timedelta(minutes=3)), fm))
    pl.call("PUT", "/api/me", {"name": "لاعب", "nickname": "", "area": "", "mute_reminders": True})
    check("muted user gets no reminder", L.run_job_once() == 0)
    pl.call("PUT", "/api/me", {"name": "لاعب", "nickname": "", "area": "", "mute_reminders": False})
    # 3-hour reminder
    db.execute("UPDATE matches SET starts_at=? WHERE id=?", (L.iso(L.now_utc() + timedelta(hours=2, minutes=50)), mid))
    L.run_job_once()
    n3 = db.execute("SELECT COUNT(*) n FROM notifications WHERE match_id=? AND type='match_3h'", (mid,)).fetchone()["n"]
    check("3-hour reminder goes to the 3 confirmed players, once", n3 == 3 and L.run_job_once() == 0, str(n3))
    # notifications API
    cn = players[confirmed_idx[1]].call("GET", "/api/notifications")[1]
    check("notification list has unread items", cn["unread"] >= 1 and cn["items"][0]["code"] == code)
    players[confirmed_idx[1]].call("POST", "/api/notifications/read", {"all": True})
    check("mark all read", players[confirmed_idx[1]].call("GET", "/api/notifications")[1]["unread"] == 0)
    db.execute("UPDATE matches SET starts_at=? WHERE id=?", (L.iso(now + timedelta(days=1)), mid))

    # --- owner day screen
    s, r = owner.call("GET", f"/api/owner/day?date={d}")
    check("owner day lists the match with organizer phone", s == 200 and r["groups"][0]["items"][0]["organizer_phone"] == "01077770002")
    check("summary text is plain Arabic", "ماتشات يوم" in r["summary"] and "01077770002" in r["summary"])
    s, _ = org.call("GET", f"/api/owner/day?date={d}")
    check("organizer cannot open the owner screen", s == 403)
    s, _ = owner.call("POST", f"/api/owner/matches/{code}/confirm", {"on": True})
    check("owner confirms booking", s == 200)
    s, _ = owner.call("POST", "/api/owner/blocks", {"pitch_id": pid, "date": fd, "time": "10:00"})
    check("owner blocks a slot", s == 200)
    s, r = org.call("POST", "/api/matches", {"pitch_id": pid, "date": fd, "time": "10:00", "max_players": 10, "price": 0,
                                              "opens_date": od, "opens_time": ot})
    check("match on a blocked slot is refused", s == 409 and r["error"] == "blocked")
    s, _ = owner.call("POST", f"/api/owner/matches/{code}/cancel")
    check("owner cancels match", s == 200 and owner.call("GET", f"/api/matches/{code}")[1]["state"] == "cancelled")
    s, r = players[2].call("POST", f"/api/matches/{code}/register")
    check("cannot register in cancelled match", s == 409)
    # a different owner cannot touch it
    o2 = Client(); o2.login("01099990000", "مالك تاني", owner=True)
    s, _ = o2.call("POST", f"/api/owner/matches/{future}/cancel")
    check("other owner cannot cancel", s == 403)

    # --- repeat match
    s, r = org.call("POST", f"/api/matches/{future}/repeat")
    nm = org.call("GET", f"/api/matches/{r['code']}")[1]
    old = org.call("GET", f"/api/matches/{future}")[1]
    dd = L.parse_iso(nm["starts_at"]) - L.parse_iso(old["starts_at"])
    check("repeat creates a new match a week later", s == 200 and abs(dd.total_seconds() - 7 * 86400) <= 3600 and nm["code"] != future)

    # --- profile & delete
    me = pl.call("PUT", "/api/me", {"name": "لاعب جديد", "nickname": "نيك", "area": "الزقازيق"})[1]
    check("profile has no position field", "position" not in me and "preferred_position" not in me)
    check("matches joined is a count", isinstance(me["matches_joined"], int))
    s, _ = pl.call("DELETE", "/api/me")
    check("delete account", s == 200 and pl.call("GET", "/api/me")[0] == 401)
    check("deleted data is gone", db.execute("SELECT COUNT(*) n FROM users WHERE phone='01055550000'").fetchone()["n"] == 0
          and db.execute("SELECT COUNT(*) n FROM subscriptions WHERE match_id=?", (fm,)).fetchone()["n"] == 0)

    # --- demo seed
    check("demo seed runs", L.seed_demo() is True and L.seed_demo() is False)
    dm = db.execute("SELECT COUNT(*) n FROM matches WHERE is_demo=1").fetchone()["n"]
    check("seed has 3 demo matches / 14 players", dm == 3 and db.execute("SELECT COUNT(*) n FROM users WHERE is_demo=1 AND phone LIKE '010000001%'").fetchone()["n"] == 14)
finally:
    proc.terminate()

print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else "")
sys.exit(1 if fails else 0)
