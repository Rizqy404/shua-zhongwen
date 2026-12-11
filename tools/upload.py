#!/usr/bin/env python3
"""Upload library/ to the ShuaZhongwen folder in Google Drive, with no browser tab to keep awake.

Sign in once (opens the browser; pick the Drive account and Allow):
  python tools/upload.py login
Then, any time:
  python tools/upload.py            # one upload pass
  python tools/upload.py --watch    # a pass every 10 minutes, until you close the window

Same rules as tools/upload.html:
  - new files are uploaded, catalog.json last so the app never lists a clip that is still uploading
  - .json files are re-uploaded when changed on the PC; videos and covers only once
  - clips deleted in the app (in the Drive trash or in _deleted.json) are never uploaded again
It also writes _storage.json (Drive space used) for the owner's stats screen and warns at 80% full.

Needs data/oauth_desktop.json: {"client_id": ..., "client_secret": ...} of a "Desktop app"
OAuth client in the shua-zhongwen Google Cloud project. The sign-in is kept in data/drive_token.json
(data/ is git-ignored). Uses only the requests package.
"""
import base64
import hashlib
import http.server
import json
import secrets
import sys
import threading
import time
import urllib.parse
import webbrowser
from datetime import datetime
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
LIB = ROOT / "library"
CLIENT = ROOT / "data" / "oauth_desktop.json"
TOKEN = ROOT / "data" / "drive_token.json"
FOLDER = "ShuaZhongwen"
SCOPE = "https://www.googleapis.com/auth/drive"
API = "https://www.googleapis.com/drive/v3/files"
UP = "https://www.googleapis.com/upload/drive/v3/files"
TYPES = {"mp4": "video/mp4", "jpg": "image/jpeg", "json": "application/json"}
EVERY = 10 * 60
WARN_AT = 0.8


def log(msg):
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def client():
    if not CLIENT.exists():
        sys.exit(f"missing {CLIENT}: the Desktop OAuth client id and secret")
    return json.loads(CLIENT.read_text(encoding="utf-8"))


# ---------- sign-in: OAuth for installed apps (loopback redirect + PKCE) ----------
def login(hint=None):
    c = client()
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    got = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if q.get("state", [""])[0] == state:
                got.update({k: v[0] for k, v in q.items()})
            ok = "code" in got
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(("<h2>" + ("已登录 ✓ 可以关闭这个页面。" if ok else "登录没有完成，请回到终端重试。") + "</h2>").encode())

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    redirect = f"http://127.0.0.1:{srv.server_port}/"
    params = {"client_id": c["client_id"], "redirect_uri": redirect, "response_type": "code", "scope": SCOPE,
              "access_type": "offline", "prompt": "consent", "state": state,
              "code_challenge": challenge, "code_challenge_method": "S256"}
    if hint:
        params["login_hint"] = hint
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode(params)
    log("opening the browser for Google sign-in (if it does not open, paste this link):\n" + url)
    webbrowser.open(url)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    for _ in range(600):
        if got:
            break
        time.sleep(0.5)
    srv.shutdown()
    if "code" not in got:
        sys.exit("sign-in not completed: " + got.get("error", "timed out"))
    r = requests.post("https://oauth2.googleapis.com/token", data={
        "client_id": c["client_id"], "client_secret": c["client_secret"], "code": got["code"],
        "code_verifier": verifier, "grant_type": "authorization_code", "redirect_uri": redirect}, timeout=30)
    r.raise_for_status()
    t = r.json()
    if "refresh_token" not in t:
        sys.exit("Google returned no refresh token; run login again")
    TOKEN.write_text(json.dumps({"refresh_token": t["refresh_token"]}), encoding="utf-8")
    log("signed in ✓ (kept in data/drive_token.json; no need to sign in again)")


class Drive:
    def __init__(self):
        if not TOKEN.exists():
            sys.exit("not signed in yet: run  python tools/upload.py login")
        self.refresh = json.loads(TOKEN.read_text(encoding="utf-8"))["refresh_token"]
        self.token, self.exp = None, 0
        self.s = requests.Session()

    def auth(self):
        if time.time() > self.exp:
            c = client()
            r = requests.post("https://oauth2.googleapis.com/token", data={
                "client_id": c["client_id"], "client_secret": c["client_secret"],
                "refresh_token": self.refresh, "grant_type": "refresh_token"}, timeout=30)
            if r.status_code == 400 and "invalid_grant" in r.text:
                sys.exit("the saved sign-in was revoked: run  python tools/upload.py login")
            r.raise_for_status()
            t = r.json()
            self.token, self.exp = t["access_token"], time.time() + t["expires_in"] - 120
        return {"Authorization": "Bearer " + self.token}

    def call(self, method, url, **kw):
        for attempt in range(4):
            r = self.s.request(method, url, headers={**self.auth(), **kw.pop("headers", {})}, timeout=300, **kw)
            if r.status_code in (429, 500, 502, 503, 504) and attempt < 3:
                time.sleep(5 * (attempt + 1))
                continue
            if not r.ok:
                raise RuntimeError(f"{r.status_code} {r.text[:200]}")
            return r

    def list(self, q):
        out, page = [], ""
        while True:
            p = self.call("GET", API, params={"q": q, "pageSize": 1000, "pageToken": page,
                                              "fields": "nextPageToken,files(id,name,modifiedTime)"}).json()
            out += p["files"]
            page = p.get("nextPageToken")
            if not page:
                return out

    def create(self, name, parent, data, mime):
        meta = json.dumps({"name": name, "parents": [parent]})
        boundary = "shua" + secrets.token_hex(8)
        body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n"
                f"--{boundary}\r\nContent-Type: {mime}\r\n\r\n").encode() + data + f"\r\n--{boundary}--".encode()
        self.call("POST", UP, params={"uploadType": "multipart", "fields": "id"}, data=body,
                  headers={"Content-Type": f"multipart/related; boundary={boundary}"})

    def update(self, fid, data, mime):
        self.call("PATCH", f"{UP}/{fid}", params={"uploadType": "media"}, data=data, headers={"Content-Type": mime})


def ts(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def run(d):
    folders = d.list(f"name='{FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents")
    if folders:
        folder = folders[0]["id"]
    else:
        folder = d.call("POST", API, json={"name": FOLDER, "mimeType": "application/vnd.google-apps.folder"}).json()["id"]
        log("created folder " + FOLDER)
    existing = {f["name"]: f for f in d.list(f"'{folder}' in parents and trashed=false")}
    trashed = {f["name"] for f in d.list(f"'{folder}' in parents and trashed=true")}
    deleted = set(d.call("GET", f"{API}/{existing['_deleted.json']['id']}", params={"alt": "media"}).json()) \
        if "_deleted.json" in existing else set()
    names = sorted((p.name for p in LIB.iterdir() if p.suffix in (".mp4", ".jpg", ".json") and ".part." not in p.name),
                   key=lambda n: n == "catalog.json")
    up = upd = skip = 0
    for name in names:
        ext, have = name.rsplit(".", 1)[1], existing.get(name)
        if name in trashed or name.rsplit(".", 1)[0] in deleted:
            skip += 1
            continue
        if have and (ext != "json" or (LIB / name).stat().st_mtime <= ts(have["modifiedTime"])):
            skip += 1
            continue
        data = (LIB / name).read_bytes()
        if have:
            d.update(have["id"], data, TYPES[ext])
            upd += 1
        else:
            d.create(name, folder, data, TYPES[ext])
            log(f"uploaded {name} ({len(data) // 1024} KB)")
            up += 1
    log(f"done ✓  new {up}, updated {upd}, unchanged {skip}")
    storage(d, folder, existing)


def storage(d, folder, existing):
    q = d.call("GET", "https://www.googleapis.com/drive/v3/about", params={"fields": "storageQuota"}).json()["storageQuota"]
    used, limit = int(q.get("usage", 0)), int(q.get("limit", 0) or 0)
    share = used / limit if limit else 0
    gb = lambda b: round(b / 1e9, 1)
    log(f"Drive space: {gb(used)} of {gb(limit)} GB ({share:.0%})")
    if share >= WARN_AT:
        log(f"⚠ Drive is {share:.0%} full: time to add another storage account")
    data = json.dumps({"used": used, "limit": limit, "at": int(time.time())}).encode()
    if "_storage.json" in existing:
        d.update(existing["_storage.json"]["id"], data, "application/json")
    else:
        d.create("_storage.json", folder, data, "application/json")


def main():
    args = sys.argv[1:]
    if args[:1] == ["login"]:
        return login(args[1] if len(args) > 1 else None)
    d = Drive()
    while True:
        try:
            run(d)
        except SystemExit:
            raise
        except Exception as e:  # network trouble: try again next round
            log(f"error: {e}")
        if "--watch" not in args:
            return
        log(f"next upload at {datetime.fromtimestamp(time.time() + EVERY):%H:%M}")
        time.sleep(EVERY)


if __name__ == "__main__":
    main()
