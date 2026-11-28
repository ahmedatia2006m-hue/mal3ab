#!/usr/bin/env python3
"""ملعب الشلة - HTTP server (standard library only).

Run:  python3 server.py            (http://localhost:8000)
Demo: python3 server.py --seed     (also creates clearly-labeled demo data)
"""
import base64
import json
import mimetypes
import os
import re
import secrets
import sys
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import logic as L
from logic import ApiError

STATIC = os.path.join(L.BASE, "static")
ROUTES = []
MAX_BODY = 600_000


def route(method, pattern):
    rx = re.compile("^" + pattern + "$")

    def deco(fn):
        ROUTES.append((method, rx, fn))
        return fn
    return deco


class Ctx:
    def __init__(self, db, user, body, query):
        self.db, self.user, self.body, self.query = db, user, body, query
        self.cookies = []

    def need_user(self):
        if not self.user:
            raise ApiError(401, "login_required", "سجّل دخول الأول.")
        return self.user

    def need_role(self, role):
        u = self.need_user()
        if not u[role]:
            raise ApiError(403, "role_required", "الصفحة دي مش متاحة لحسابك.")
        return u


# ------------------------------------------------------------------- auth
@route("POST", "/api/auth/request")
def auth_request(c):
    phone = L.norm_phone(c.body.get("phone"))
    name = L.clean_text(c.body.get("name"), 40)
    exists = c.db.execute("SELECT 1 FROM users WHERE phone=?", (phone,)).fetchone()
    if not exists and not name:
        raise ApiError(400, "name_required", "اكتب اسمك.")
    code = f"{secrets.randbelow(10 ** 6):06d}"
    c.db.execute("INSERT OR REPLACE INTO login_codes(phone, code, expires_at, attempts) VALUES(?,?,?,0)",
                 (phone, code, L.iso(L.now_utc() + timedelta(minutes=10))))
    # MOCK: no SMS service. The code is returned so the screen can show it.
    return {"phone": phone, "mock_code": code, "new_user": not exists}


@route("POST", "/api/auth/verify")
def auth_verify(c):
    phone = L.norm_phone(c.body.get("phone"))
    code = re.sub(r"\D", "", str(c.body.get("code") or "").translate(L.AR_DIGITS))
    row = c.db.execute("SELECT * FROM login_codes WHERE phone=?", (phone,)).fetchone()
    if not row or L.parse_iso(row["expires_at"]) < L.now_utc():
        raise ApiError(400, "code_expired", "الكود انتهى. ابعت كود جديد.")
    if row["attempts"] >= 5:
        raise ApiError(429, "too_many", "محاولات كتير. ابعت كود جديد.")
    if not secrets.compare_digest(row["code"], code):
        c.db.execute("UPDATE login_codes SET attempts=attempts+1 WHERE phone=?", (phone,))
        raise ApiError(400, "bad_code", "الكود غلط.")
    user = c.db.execute("SELECT * FROM users WHERE phone=?", (phone,)).fetchone()
    if not user:
        name = L.clean_text(c.body.get("name"), 40, True, "الاسم")
        if not c.body.get("consent"):
            raise ApiError(400, "consent_required", "لازم توافق على الشرط الأول.")
        cur = c.db.execute(
            "INSERT INTO users(phone, name, is_organizer, is_owner, consent_at, created_at) VALUES(?,?,?,?,?,?)",
            (phone, name, int(bool(c.body.get("organizer"))), int(bool(c.body.get("owner"))),
             L.iso(L.now_utc()), L.iso(L.now_utc())))
        user = c.db.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
    c.db.execute("DELETE FROM login_codes WHERE phone=?", (phone,))
    token = secrets.token_urlsafe(32)
    c.db.execute("INSERT INTO sessions(token, user_id, created_at) VALUES(?,?,?)", (token, user["id"], L.iso(L.now_utc())))
    c.cookies.append(f"sid={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={30 * 86400}")
    return me_json(c.db, user)


@route("POST", "/api/auth/logout")
def auth_logout(c):
    cookie = SimpleCookie(c.headers_cookie) if getattr(c, "headers_cookie", "") else None
    if cookie and "sid" in cookie:
        c.db.execute("DELETE FROM sessions WHERE token=?", (cookie["sid"].value,))
    c.cookies.append("sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
    return {"ok": True}


def me_json(db, u):
    joined = db.execute("SELECT COUNT(*) n FROM registrations WHERE user_id=? AND status='confirmed'", (u["id"],)).fetchone()["n"]
    unread = db.execute("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL", (u["id"],)).fetchone()["n"]
    return {
        "id": u["id"], "phone": u["phone"], "name": u["name"], "nickname": u["nickname"] or "", "area": u["area"] or "",
        "has_photo": bool(u["photo_v"]), "photo_v": u["photo_v"], "is_organizer": bool(u["is_organizer"]),
        "is_owner": bool(u["is_owner"]), "mute_reminders": bool(u["mute_reminders"]),
        "matches_joined": joined, "unread": unread, "server_now": L.iso(L.now_utc()), "is_demo": bool(u["is_demo"]),
    }


@route("GET", "/api/me")
def get_me(c):
    return me_json(c.db, c.need_user())


@route("PUT", "/api/me")
def put_me(c):
    u = c.need_user()
    d = c.body
    name = L.clean_text(d.get("name"), 40, True, "الاسم")
    nick = L.clean_text(d.get("nickname"), 20)
    area = L.clean_text(d.get("area"), 40)
    c.db.execute(
        "UPDATE users SET name=?, nickname=?, area=?, is_organizer=?, is_owner=?, mute_reminders=? WHERE id=?",
        (name, nick or None, area or None, int(bool(d.get("is_organizer"))), int(bool(d.get("is_owner"))),
         int(bool(d.get("mute_reminders"))), u["id"]))
    return me_json(c.db, c.db.execute("SELECT * FROM users WHERE id=?", (u["id"],)).fetchone())


@route("PUT", "/api/me/photo")
def put_photo(c):
    u = c.need_user()
    data = c.body.get("data")
    if not data:
        c.db.execute("UPDATE users SET photo=NULL, photo_v=0 WHERE id=?", (u["id"],))
    else:
        m = re.fullmatch(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)", str(data))
        if not m:
            raise ApiError(400, "bad_photo", "الصورة مش مظبوطة.")
        raw = base64.b64decode(m.group(2))
        if len(raw) > 250_000:
            raise ApiError(400, "photo_big", "الصورة كبيرة.")
        c.db.execute("UPDATE users SET photo=?, photo_v=photo_v+1 WHERE id=?", (raw, u["id"]))
    return me_json(c.db, c.db.execute("SELECT * FROM users WHERE id=?", (u["id"],)).fetchone())


@route("DELETE", "/api/me")
def delete_me(c):
    u = c.need_user()
    c.db.execute("DELETE FROM users WHERE id=?", (u["id"],))  # cascades: registrations, subscriptions, notifications, sessions, own matches & pitches
    c.cookies.append("sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
    return {"ok": True}


@route("GET", r"/photo/(?P<uid>\d+)")
def photo(c, uid):
    c.need_user()
    r = c.db.execute("SELECT photo FROM users WHERE id=?", (uid,)).fetchone()
    if not r or not r["photo"]:
        raise ApiError(404, "no_photo", "مفيش صورة.")
    return ("raw", "image/jpeg", bytes(r["photo"]))


# ----------------------------------------------------------------- matches
@route("GET", "/api/home")
def home(c):
    u = c.need_user()
    now = L.now_utc()
    rows = c.db.execute("SELECT * FROM matches WHERE starts_at > ? ORDER BY starts_at", (L.iso(now),)).fetchall()
    mine, open_ = [], []
    for m in rows:
        card = L.match_card(c.db, m, u["id"], now)
        if card["my_status"] in ("confirmed", "waiting"):
            mine.append(card)
        elif m["status"] == "active":
            open_.append(card)
    organized = []
    if u["is_organizer"]:
        for m in c.db.execute("SELECT * FROM matches WHERE organizer_id=? AND starts_at > ? ORDER BY starts_at", (u["id"], L.iso(now))):
            organized.append(L.match_card(c.db, m, u["id"], now))
    return {"server_now": L.iso(now), "mine": mine, "open": open_, "organized": organized}


@route("POST", "/api/matches")
def create_match(c):
    u = c.need_user()
    m = L.create_match(c.db, u, c.body)
    return {"code": m["share_code"]}


@route("GET", r"/api/matches/(?P<code>[a-z0-9]+)")
def get_match(c, code):
    u = c.need_user()
    return L.match_view(c.db, L.get_match_by_code(c.db, code), u)


@route("POST", r"/api/matches/(?P<code>[a-z0-9]+)/register")
def match_register(c, code):
    u = c.need_user()
    status = L.register(c.db, code, u)
    return {"status": status, "match": L.match_view(c.db, L.get_match_by_code(c.db, code), u)}


@route("POST", r"/api/matches/(?P<code>[a-z0-9]+)/cancel")
def match_cancel(c, code):
    u = c.need_user()
    L.drop_player(c.db, code, u["id"])
    return {"match": L.match_view(c.db, L.get_match_by_code(c.db, code), u)}


@route("POST", r"/api/matches/(?P<code>[a-z0-9]+)/subscribe")
def match_subscribe(c, code):
    u = c.need_user()
    m = L.get_match_by_code(c.db, code)
    if c.body.get("on", True):
        c.db.execute("INSERT OR IGNORE INTO subscriptions(match_id, user_id) VALUES(?,?)", (m["id"], u["id"]))
    else:
        c.db.execute("DELETE FROM subscriptions WHERE match_id=? AND user_id=?", (m["id"], u["id"]))
    return {"subscribed": bool(c.body.get("on", True))}


@route("POST", r"/api/matches/(?P<code>[a-z0-9]+)/remove")
def match_remove(c, code):
    u = c.need_user()
    m = L.get_match_by_code(c.db, code)
    if m["organizer_id"] != u["id"]:
        raise ApiError(403, "not_organizer", "ده للمنظم بس.")
    try:
        target = int(c.body.get("user_id"))
    except (TypeError, ValueError):
        raise ApiError(400, "bad_user", "اللاعب مش محدد.")
    L.drop_player(c.db, code, target)
    return {"match": L.match_view(c.db, L.get_match_by_code(c.db, code), u)}


@route("POST", r"/api/matches/(?P<code>[a-z0-9]+)/repeat")
def match_repeat(c, code):
    u = c.need_user()
    m = L.get_match_by_code(c.db, code)
    if m["organizer_id"] != u["id"]:
        raise ApiError(403, "not_organizer", "ده للمنظم بس.")
    n = L.repeat_match(c.db, u, m)
    return {"code": n["share_code"]}


# ----------------------------------------------------------- notifications
@route("GET", "/api/notifications")
def notifications(c):
    u = c.need_user()
    rows = c.db.execute(
        """SELECT n.id, n.type, n.body, n.sent_at, n.read_at, m.share_code code
           FROM notifications n JOIN matches m ON m.id=n.match_id
           WHERE n.user_id=? ORDER BY n.sent_at DESC, n.id DESC LIMIT 100""", (u["id"],)).fetchall()
    unread = sum(1 for r in rows if not r["read_at"])
    return {"unread": unread, "items": [dict(r) for r in rows]}


@route("POST", "/api/notifications/read")
def notifications_read(c):
    u = c.need_user()
    now = L.iso(L.now_utc())
    if c.body.get("all"):
        c.db.execute("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL", (now, u["id"]))
    else:
        c.db.execute("UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL",
                     (now, int(c.body.get("id") or 0), u["id"]))
    return {"ok": True}


# ------------------------------------------------------------------ pitches
@route("GET", "/api/pitches")
def pitches(c):
    c.need_user()
    rows = c.db.execute("SELECT id, name, address, hourly_price, owner_id, is_demo FROM pitches ORDER BY name").fetchall()
    return {"items": [dict(r) for r in rows]}


@route("POST", "/api/pitches")
def add_pitch(c):
    u = c.need_role("is_owner")
    name = L.clean_text(c.body.get("name"), 60, True, "اسم الملعب")
    addr = L.clean_text(c.body.get("address"), 120)
    try:
        price = float(c.body.get("hourly_price") or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "bad_price", "السعر مش مظبوط.")
    if not 0 <= price <= 100000:
        raise ApiError(400, "bad_price", "السعر مش مظبوط.")
    cur = c.db.execute("INSERT INTO pitches(owner_id, name, address, hourly_price) VALUES(?,?,?,?)", (u["id"], name, addr, price))
    return {"id": cur.lastrowid}


@route("GET", "/api/owner/pitches")
def owner_pitches(c):
    u = c.need_role("is_owner")
    rows = c.db.execute("SELECT id, name, address, hourly_price, is_demo FROM pitches WHERE owner_id=? ORDER BY name", (u["id"],)).fetchall()
    return {"items": [dict(r) for r in rows]}


STATE_AR = {"open": "مفتوح للتسجيل", "full": "مكتمل", "not_open": "لسه مفتحش", "cancelled": "اتلغى"}


@route("GET", "/api/owner/day")
def owner_day(c):
    u = c.need_role("is_owner")
    date_s = (c.query.get("date") or [""])[0] or L.to_cairo(L.now_utc()).strftime("%Y-%m-%d")
    day_start = L.cairo_to_utc(date_s, "00:00")
    next_day = (L.to_cairo(day_start).replace(tzinfo=None) + timedelta(days=1)).replace(tzinfo=L.CAIRO).astimezone(timezone.utc)
    now = L.now_utc()
    groups, lines = [], [f"ماتشات يوم {L.ar_date(day_start)}"]
    for p in c.db.execute("SELECT * FROM pitches WHERE owner_id=? ORDER BY name", (u["id"],)).fetchall():
        items = []
        for m in c.db.execute("SELECT * FROM matches WHERE pitch_id=? AND starts_at>=? AND starts_at<? ORDER BY starts_at",
                              (p["id"], L.iso(day_start), L.iso(next_day))).fetchall():
            org = c.db.execute("SELECT name, nickname, phone FROM users WHERE id=?", (m["organizer_id"],)).fetchone()
            cnt, wait = L.counts(c.db, m["id"])
            state = L.match_state(m, cnt, now)
            items.append({"kind": "match", "code": m["share_code"], "starts_at": m["starts_at"],
                          "organizer_name": org["name"], "organizer_phone": org["phone"],
                          "confirmed": cnt, "max_players": m["max_players"], "waiting": wait,
                          "state": state, "owner_confirmed": bool(m["owner_confirmed"]), "is_demo": bool(m["is_demo"])})
        for b in c.db.execute("SELECT * FROM blocks WHERE pitch_id=? AND starts_at>=? AND starts_at<? ORDER BY starts_at",
                              (p["id"], L.iso(day_start), L.iso(next_day))).fetchall():
            items.append({"kind": "block", "id": b["id"], "starts_at": b["starts_at"], "is_demo": bool(b["is_demo"])})
        items.sort(key=lambda i: i["starts_at"])
        groups.append({"pitch_id": p["id"], "pitch_name": p["name"], "items": items})
        lines.append("")
        lines.append(p["name"])
        if not items:
            lines.append("- مفيش ماتشات")
        for i in items:
            t = L.ar_time(L.parse_iso(i["starts_at"]))
            if i["kind"] == "block":
                lines.append(f"- {t}: الساعة مقفولة")
            else:
                booked = " - الحجز متأكد" if i["owner_confirmed"] else ""
                lines.append(f"- {t}: {i['organizer_name']} ({i['organizer_phone']}) - {i['confirmed']}/{i['max_players']} - "
                             f"{STATE_AR[i['state']]}{booked}")
    return {"date": date_s, "groups": groups, "summary": "\n".join(lines)}


def _owned_match(c, code):
    u = c.need_role("is_owner")
    m = L.get_match_by_code(c.db, code)
    if L.pitch_owner_id(c.db, m) != u["id"]:
        raise ApiError(403, "not_your_pitch", "الماتش ده مش على ملعب بتاعك.")
    return m


@route("POST", r"/api/owner/matches/(?P<code>[a-z0-9]+)/confirm")
def owner_confirm(c, code):
    m = _owned_match(c, code)
    on = int(bool(c.body.get("on", True)))
    c.db.execute("UPDATE matches SET owner_confirmed=? WHERE id=?", (on, m["id"]))
    return {"owner_confirmed": bool(on)}


@route("POST", r"/api/owner/matches/(?P<code>[a-z0-9]+)/cancel")
def owner_cancel(c, code):
    m = _owned_match(c, code)
    c.db.execute("UPDATE matches SET status='cancelled' WHERE id=?", (m["id"],))
    return {"ok": True}


@route("POST", "/api/owner/blocks")
def owner_block(c):
    u = c.need_role("is_owner")
    pid = int(c.body.get("pitch_id") or 0)
    p = c.db.execute("SELECT * FROM pitches WHERE id=? AND owner_id=?", (pid, u["id"])).fetchone()
    if not p:
        raise ApiError(403, "not_your_pitch", "الملعب ده مش بتاعك.")
    starts = L.cairo_to_utc(c.body.get("date"), c.body.get("time"))
    end = starts + timedelta(minutes=L.SLOT_MINUTES)
    for m in c.db.execute("SELECT starts_at FROM matches WHERE pitch_id=? AND status='active'", (pid,)).fetchall():
        ms = L.parse_iso(m["starts_at"])
        if starts <= ms < end:
            raise ApiError(409, "has_match", "فيه ماتش في الساعة دي. إلغي الماتش الأول.")
    c.db.execute("INSERT INTO blocks(pitch_id, starts_at) VALUES(?,?)", (pid, L.iso(starts)))
    return {"ok": True}


@route("POST", r"/api/owner/blocks/(?P<bid>\d+)/delete")
def owner_unblock(c, bid):
    u = c.need_role("is_owner")
    c.db.execute("DELETE FROM blocks WHERE id=? AND pitch_id IN (SELECT id FROM pitches WHERE owner_id=?)", (bid, u["id"]))
    return {"ok": True}


# ------------------------------------------------------------------ server
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "Mal3abElShella"

    def log_message(self, fmt, *args):
        if os.environ.get("MES_VERBOSE"):
            super().log_message(fmt, *args)

    def _send(self, status, body, ctype, headers=()):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status, obj, cookies=()):
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8",
                   [("Set-Cookie", c) for c in cookies] + [("Cache-Control", "no-store")])

    def _static(self, path):
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        full = os.path.realpath(os.path.join(STATIC, rel))
        if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            full = os.path.join(STATIC, "index.html")  # SPA fallback
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            data = f.read()
        self._send(200, data, ctype, [("Cache-Control", "no-cache")])

    def _handle(self, method):
        url = urlparse(self.path)
        path = url.path
        if method == "GET" and not path.startswith(("/api/", "/photo/")):
            return self._static(path)
        db = L.connect()
        try:
            body = {}
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_BODY:
                raise ApiError(413, "too_big", "الطلب كبير.")
            if n:
                try:
                    body = json.loads(self.rfile.read(n).decode("utf-8"))
                    if not isinstance(body, dict):
                        raise ValueError
                except ValueError:
                    raise ApiError(400, "bad_json", "الطلب مش مظبوط.")
            cookie = SimpleCookie(self.headers.get("Cookie") or "")
            user = None
            if "sid" in cookie:
                user = db.execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?",
                                  (cookie["sid"].value,)).fetchone()
            ctx = Ctx(db, user, body, parse_qs(url.query))
            ctx.headers_cookie = self.headers.get("Cookie") or ""
            for m, rx, fn in ROUTES:
                if m == method:
                    mt = rx.match(path)
                    if mt:
                        res = fn(ctx, **mt.groupdict())
                        if isinstance(res, tuple) and res[0] == "raw":
                            return self._send(200, res[2], res[1], [("Cache-Control", "private, max-age=3600")])
                        return self._json(200, res, ctx.cookies)
            raise ApiError(404, "no_route", "مش موجود.")
        except ApiError as e:
            self._json(e.status, {"error": e.code, "message": e.message})
        except Exception as e:  # noqa
            import traceback
            traceback.print_exc()
            self._json(500, {"error": "server", "message": "حصلت مشكلة عندنا. جرّب تاني."})
        finally:
            db.close()

    def do_GET(self): self._handle("GET")
    def do_POST(self): self._handle("POST")
    def do_PUT(self): self._handle("PUT")
    def do_DELETE(self): self._handle("DELETE")


def main():
    L.init_db()
    if "--seed" in sys.argv:
        print("demo data created" if L.seed_demo() else "demo data already exists")
    L.start_job_thread()
    port = int(os.environ.get("PORT", "8000"))
    host = os.environ.get("HOST", "0.0.0.0")
    srv = ThreadingHTTPServer((host, port), Handler)
    srv.daemon_threads = True
    print(f"ملعب الشلة running on http://localhost:{port}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
