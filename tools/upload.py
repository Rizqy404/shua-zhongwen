#!/usr/bin/env python3
"""Upload library/ to the ShuaZhongwen folder in Google Drive, with no browser tab to keep awake.

Sign in once (opens the browser; pick the Drive account and Allow):
  python tools/upload.py login                 # the main account (owner of the app)
  python tools/upload.py login store2          # an extra storage account, any name you like
Then, any time:
  python tools/upload.py            # one upload pass
  python tools/upload.py --watch    # a pass every 10 minutes, until you close the window

Same rules as tools/upload.html:
  - new files are uploaded, catalog.json last so the app never lists a clip that is still uploading
  - .json files are re-uploaded when changed on the PC; videos and covers only once
  - clips deleted in the app (in the Drive trash or in _deleted.json) are never uploaded again
More space: new clips go to the first account with room (main first, then the extra accounts in
name order); each clip's video, cover and subtitles stay together in one account. Extra folders are
shared read-only with the main account and the robot, and listed in _folders.json, so the app finds
them. _storage.json (space per account) feeds the owner's stats screen.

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
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
LIB = ROOT / "library"
CLIENT = ROOT / "data" / "oauth_desktop.json"
TOKEN = ROOT / "data" / "drive_token.json"          # the main account
TOKENS = ROOT / "data" / "drive_tokens"             # extra storage accounts, one file each
READER = "shua-reader@shua-zhongwen.iam.gserviceaccount.com"  # robot that streams to friends
KEEP_FREE = 300_000_000                              # leave room in each account for mail and photos
FOLDER = "ShuaZhongwen"
SCOPE = "https://www.googleapis.com/auth/drive"
API = "https://www.googleapis.com/drive/v3/files"
UP = "https://www.googleapis.com/upload/drive/v3/files"
TYPES = {"mp4": "video/mp4", "jpg": "image/jpeg", "json": "application/json"}
EVERY = 10 * 60


def log(msg):
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def client():
    if not CLIENT.exists():
        sys.exit(f"missing {CLIENT}: the Desktop OAuth client id and secret")
    return json.loads(CLIENT.read_text(encoding="utf-8"))


# ---------- sign-in: OAuth for installed apps (loopback redirect + PKCE) ----------
def login(name="main", hint=None):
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
    path = token_path(name)
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps({"refresh_token": t["refresh_token"]}), encoding="utf-8")
    log(f"signed in ✓ as '{name}' (kept in {path.relative_to(ROOT)}; no need to sign in again)")


def token_path(name):
    return TOKEN if name == "main" else TOKENS / f"{name}.json"


class Drive:
    def __init__(self, name="main"):
        path = token_path(name)
        if not path.exists():
            sys.exit(f"'{name}' not signed in yet: run  python tools/upload.py login" + ("" if name == "main" else " " + name))
        self.refresh = json.loads(path.read_text(encoding="utf-8"))["refresh_token"]
        self.token, self.exp = None, 0
        self.s = requests.Session()

    def auth(self):
        if time.time() > self.exp:
            c = client()
            r = requests.post("https://oauth2.googleapis.com/token", data={
                "client_id": c["client_id"], "client_secret": c["client_secret"],
                "refresh_token": self.refresh, "grant_type": "refresh_token"}, timeout=30)
            if r.status_code == 400 and "invalid_grant" in r.text:
                sys.exit("a saved sign-in was revoked: run  python tools/upload.py login [NAME] again")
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


def gb(b):
    return round(b / 1e9, 1)


class Account:
    """One Google account's ShuaZhongwen folder: the main one, or an extra storage account."""

    def __init__(self, name):
        self.name, self.d = name, Drive(name)
        q = self.d.call("GET", "https://www.googleapis.com/drive/v3/about",
                        params={"fields": "storageQuota,user(emailAddress)"}).json()
        self.email = q["user"]["emailAddress"]
        self.used, self.limit = int(q["storageQuota"].get("usage", 0)), int(q["storageQuota"].get("limit", 0) or 0)
        folders = self.d.list(f"name='{FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents")
        if folders:
            self.folder = folders[0]["id"]
        else:
            self.folder = self.d.call("POST", API, json={"name": FOLDER, "mimeType": "application/vnd.google-apps.folder"}).json()["id"]
            log(f"[{name}] created folder {FOLDER}")
        self.files = {f["name"]: f for f in self.d.list(f"'{self.folder}' in parents and trashed=false")}
        self.trashed = {f["name"] for f in self.d.list(f"'{self.folder}' in parents and trashed=true")}

    def free(self):
        return (self.limit - self.used - KEEP_FREE) if self.limit else 1 << 50

    def share_with(self, emails):
        """Extra folders: the main account (the login script lists the files) and the robot (friends' downloads) may read."""
        have = {p.get("emailAddress", "").lower() for p in self.d.call(
            "GET", f"{API}/{self.folder}/permissions", params={"fields": "permissions(emailAddress)"}).json()["permissions"]}
        for e in emails:
            if e.lower() not in have:
                self.d.call("POST", f"{API}/{self.folder}/permissions", params={"sendNotificationEmail": "false"},
                            json={"role": "reader", "type": "user", "emailAddress": e})
                log(f"[{self.name}] folder shared (read-only) with {e}")

    def put(self, name, data):
        mime = TYPES[name.rsplit(".", 1)[1]]
        if name in self.files:
            self.d.update(self.files[name]["id"], data, mime)
        else:
            self.d.create(name, self.folder, data, mime)
            self.files[name] = {"id": None, "modifiedTime": datetime.now(timezone.utc).isoformat()}
            self.used += len(data)

    def trash(self, name):
        fid = self.files.pop(name)["id"]
        if fid:
            self.d.call("PATCH", f"{API}/{fid}", json={"trashed": True})


def accounts():
    """main first, then the extra storage accounts in name order (data/drive_tokens/*.json)."""
    names = ["main"] + sorted(p.stem for p in TOKENS.glob("*.json"))
    return [Account(n) for n in names]


def run():
    accts = accounts()
    main, extra = accts[0], accts[1:]
    for a in extra:
        a.share_with([main.email, READER])
    deleted = set(main.d.call("GET", f"{API}/{main.files['_deleted.json']['id']}", params={"alt": "media"}).json()) \
        if "_deleted.json" in main.files else set()
    trashed = set().union(*(a.trashed for a in accts))
    where = {}  # clip id -> the account that holds its video
    for a in accts:
        for n in a.files:
            if n.endswith(".mp4"):
                where.setdefault(n[:-4], a)

    # clips deleted in the app: free their space in every account (the app can only trash files in main)
    cleaned = 0
    for a in accts:
        for n in [n for n in a.files if n.rsplit(".", 1)[0] in deleted]:
            a.trash(n)
            cleaned += 1

    local = sorted(p.name for p in LIB.iterdir() if p.suffix in (".mp4", ".jpg", ".json") and ".part." not in p.name)
    clips = sorted({n.rsplit(".", 1)[0] for n in local if n != "catalog.json"})
    up = upd = skip = 0
    full = False
    for cid in clips:
        names = [n for n in (cid + ".mp4", cid + ".jpg", cid + ".json") if (LIB / n).exists()]
        if cid in deleted or any(n in trashed for n in names):
            skip += len(names)
            continue
        a = where.get(cid)
        if a is None:  # a new clip: the first account with room for all its files
            size = sum((LIB / n).stat().st_size for n in names)
            a = next((x for x in accts if x.free() > size), None)
            if a is None:
                full = True
                skip += len(names)
                continue
            where[cid] = a
        for n in names:
            have = a.files.get(n)
            if have and (not n.endswith(".json") or (LIB / n).stat().st_mtime <= ts(have["modifiedTime"])):
                skip += 1
                continue
            data = (LIB / n).read_bytes()
            a.put(n, data)
            if have:
                upd += 1
            else:
                up += 1
                if not n.endswith(".json"):
                    log(f"[{a.name}] uploaded {n} ({len(data) // 1024} KB)")

    # bookkeeping files live in main; catalog.json last, so the app never lists a clip that is still uploading
    main.put("_folders.json", json.dumps([a.folder for a in extra]).encode())
    main.put("_storage.json", json.dumps({
        "used": sum(a.used for a in accts), "limit": sum(a.limit for a in accts), "at": int(time.time()),
        "accounts": [{"name": a.name, "used": a.used, "limit": a.limit} for a in accts]}).encode())
    cat = main.files.get("catalog.json")
    if not cat or (LIB / "catalog.json").stat().st_mtime > ts(cat["modifiedTime"]):
        main.put("catalog.json", (LIB / "catalog.json").read_bytes())
        upd += 1
    log(f"done ✓  new {up}, updated {upd}, unchanged {skip}" + (f", freed {cleaned} deleted" if cleaned else ""))
    for a in accts:
        share = a.used / a.limit if a.limit else 0
        log(f"[{a.name}] Drive space: {gb(a.used)} of {gb(a.limit)} GB ({share:.0%})")
    total = sum(max(a.free(), 0) for a in accts)
    if full:
        log("⚠ every storage account is full: some new clips were NOT uploaded. Add one with  python tools/upload.py login NAME")
    elif total < 1e9:
        log(f"⚠ only {gb(total)} GB left in total: time to add a storage account (python tools/upload.py login NAME)")


def main():
    args = sys.argv[1:]
    if args[:1] == ["login"]:
        rest = args[1:]
        name = rest.pop(0) if rest and "@" not in rest[0] else "main"
        return login(name, rest[0] if rest else None)
    while True:
        try:
            run()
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
