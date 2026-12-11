// Where clips come from: the local library folder (on your PC) or your private Google Drive folder.
(function () {
  const cfg = window.SHUA_CONFIG;
  const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname) || location.protocol === "file:";
  const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
  // asked for only when you delete a clip: lets the app move files it uploaded to the Drive trash
  const WRITE_SCOPE = SCOPE + " https://www.googleapis.com/auth/drive.file";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
  const API = "https://www.googleapis.com/drive/v3/files";
  const CACHE = "shua-videos-v1";
  const MAX_CACHED_VIDEOS = 60;

  const local = {
    name: "本地文件夹（电脑）",
    needsSignIn: () => false,
    async catalog() { return getJson(cfg.localLibrary + "catalog.json"); },
    async clip(id) { return getJson(cfg.localLibrary + id + ".json"); },
    async videoUrl(id) { return cfg.localLibrary + id + ".mp4"; },
    async thumbUrl(id) { return cfg.localLibrary + id + ".jpg"; },
    async deletedIds() { return []; },
    async trash() { /* files on the PC stay; the app just stops showing the clip */ },
  };

  async function getJson(url, opts) {
    const r = await fetch(url, opts);
    if (!r.ok) throw new Error(r.status + " " + url);
    return r.json();
  }

  // ---------- Google Drive ----------
  let token = null, tokenExp = 0, tokenScope = "", tokenClient = null, files = null, folderId = null, pending = null;
  try {
    const t = JSON.parse(localStorage.getItem("shua-token") || "null");
    if (t && t.exp > Date.now() + 60000) { token = t.token; tokenExp = t.exp; tokenScope = t.scope || ""; }
  } catch (e) { /* ignore */ }

  function gisReady() {
    return new Promise((res, rej) => {
      let n = 0;
      (function wait() {
        if (window.google && google.accounts && google.accounts.oauth2) return res();
        if (++n > 100) return rej(new Error("Google 登录组件加载失败，请检查网络"));
        setTimeout(wait, 100);
      })();
    });
  }

  async function requestToken(prompt, scope = SCOPE) {
    if (!cfg.googleClientId) throw new Error("还没填写 Google Client ID（config.js）");
    await gisReady();
    return new Promise((resolve, reject) => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: cfg.googleClientId,
        scope,
        callback: (r) => {
          if (r.error) return reject(new Error(r.error));
          token = r.access_token;
          tokenExp = Date.now() + (r.expires_in - 60) * 1000;
          tokenScope = r.scope || scope;
          localStorage.setItem("shua-token", JSON.stringify({ token, exp: tokenExp, scope: tokenScope }));
          resolve(token);
        },
        error_callback: (e) => reject(new Error(e.type || "login failed")),
      });
      tokenClient.requestAccessToken({ prompt });
    });
  }

  // Google gives a page-only app 1-hour passes and no refresh token. After the first sign-in we never
  // show a login screen again: an expired pass is renewed on your next tap (Google needs a tap to open
  // its window), and meanwhile cached subtitles and videos keep playing.
  const tokenValid = () => !!token && Date.now() < tokenExp;
  const signedBefore = () => !!localStorage.getItem("shua-token");
  let waiters = [];
  function renewNow() {
    if (pending) return pending;
    pending = requestToken("", tokenScope.includes("drive.file") ? WRITE_SCOPE : SCOPE)
      .then((t) => { waiters.forEach((w) => w.res(t)); waiters = []; window.dispatchEvent(new Event("shua-renewed")); return t; })
      .catch((e) => { waiters.forEach((w) => w.rej(e)); waiters = []; throw e; })
      .finally(() => { pending = null; });
    return pending;
  }
  // renew a little before it runs out, so playback never stalls on a new clip
  document.addEventListener("pointerdown", () => {
    if (!cfg.scriptUrl && signedBefore() && Date.now() > tokenExp - 5 * 60000) renewNow().catch(() => {});
  }, true);

  async function authToken() {
    if (tokenValid()) return token;
    if (pending) return pending;
    if (signedBefore()) {
      window.dispatchEvent(new Event("shua-need-tap"));
      return new Promise((res, rej) => waiters.push({ res, rej }));
    }
    // once delete permission was granted, keep asking for it so a silent refresh doesn't drop it
    if (!pending) pending = requestToken("", tokenScope.includes("drive.file") ? WRITE_SCOPE : SCOPE).finally(() => { pending = null; });
    return pending;
  }
  async function writeToken() {
    if (token && Date.now() < tokenExp && tokenScope.includes("drive.file")) return token;
    return requestToken("", WRITE_SCOPE);
  }
  async function driveWrite(url, opts) {
    const r = await fetch(url, { ...opts, headers: { Authorization: "Bearer " + (await writeToken()), ...(opts.headers || {}) } });
    if (!r.ok) throw new Error("Drive " + r.status);
    return r.json();
  }

  async function driveFetch(url, asBlob) {
    let r = await fetch(url, { headers: { Authorization: "Bearer " + (await authToken()) } });
    if (r.status === 401) { token = null; r = await fetch(url, { headers: { Authorization: "Bearer " + (await authToken()) } }); }
    if (!r.ok) throw new Error("Drive " + r.status);
    return asBlob ? r.blob() : r.json();
  }

  async function fileMap() {
    if (files) return files;
    const q = encodeURIComponent(`name='${cfg.driveFolderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents`);
    const f = await driveFetch(`${API}?q=${q}&fields=files(id,name)`);
    if (!f.files.length) throw new Error(`Drive 里没有找到文件夹「${cfg.driveFolderName}」`);
    const folder = folderId = f.files[0].id;
    files = {};
    let pageToken = "";
    do {
      const qq = encodeURIComponent(`'${folder}' in parents and trashed=false`);
      const page = await driveFetch(`${API}?q=${qq}&pageSize=1000&fields=nextPageToken,files(id,name)` +
        (pageToken ? `&pageToken=${pageToken}` : ""));
      page.files.forEach((x) => { files[x.name] = x.id; });
      pageToken = page.nextPageToken || "";
    } while (pageToken);
    return files;
  }

  async function driveFile(name, kind) {
    const cache = await caches.open(CACHE);
    const key = "/drive-cache/" + name;
    let hit = await cache.match(key);
    if (kind === "json") {
      // subtitles and the clip list: fresh from Drive while the pass is valid (new translations arrive
      // that way), otherwise the copy on the phone, so the app opens without waiting for a sign-in
      if (hit && !tokenValid()) return hit.json();
      try {
        const map = await fileMap();
        if (!map[name]) throw new Error("Drive 缺少文件 " + name);
        const j = await driveFetch(`${API}/${map[name]}?alt=media`);
        await cache.put(key, new Response(JSON.stringify(j), { headers: { "Content-Type": "application/json" } }));
        return j;
      } catch (e) { if (hit) return hit.json(); throw e; }
    }
    // videos and thumbnails: keep a copy on the phone so replays and offline viewing are instant
    if (!hit) {
      const map = await fileMap();
      if (!map[name]) throw new Error("Drive 缺少文件 " + name);
      const url = `${API}/${map[name]}?alt=media`;
      const blob = await driveFetch(url, true);
      await cache.put(key, new Response(blob, { headers: { "Content-Type": blob.type || "video/mp4" } }));
      if (name.endsWith(".mp4")) {
        const keys = (await cache.keys()).filter((k) => k.url.endsWith(".mp4"));
        for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CACHED_VIDEOS))) await cache.delete(k);
      }
      hit = await cache.match(key);
    }
    return URL.createObjectURL(await hit.blob());
  }

  const drive = {
    name: "Google Drive",
    needsSignIn: () => !tokenValid() && !signedBefore(),   // only the very first time
    renew: () => renewNow(),
    signIn: () => requestToken("consent"),
    signOut() {
      if (token && window.google) google.accounts.oauth2.revoke(token, () => {});
      token = null; files = null; localStorage.removeItem("shua-token");
    },
    catalog: () => driveFile("catalog.json", "json"),
    clip: (id) => driveFile(id + ".json", "json"),
    videoUrl: (id) => driveFile(id + ".mp4", "blob"),
    thumbUrl: (id) => driveFile(id + ".jpg", "blob"),
    // clips deleted from any phone: the PC uploader skips these, the feed leaves them out
    async deletedIds() {
      try { return await driveFile("_deleted.json", "json"); } catch (e) { return []; }
    },
    // move the clip's files to the Drive trash (Drive empties it after 30 days) and record the id
    async trash(id) {
      const map = await fileMap();
      const list = await this.deletedIds().catch(() => []);
      if (!list.includes(id)) list.push(id);
      const body = new Blob([JSON.stringify(list)], { type: "application/json" });
      if (map["_deleted.json"]) await driveWrite(`${UPLOAD}/${map["_deleted.json"]}?uploadType=media`, { method: "PATCH", body });
      else {
        const form = new FormData();
        form.append("metadata", new Blob([JSON.stringify({ name: "_deleted.json", parents: [folderId] })], { type: "application/json" }));
        form.append("file", body);
        map["_deleted.json"] = (await driveWrite(`${UPLOAD}?uploadType=multipart&fields=id`, { method: "POST", body: form })).id;
      }
      for (const ext of ["mp4", "json", "jpg"]) {
        const name = id + "." + ext;
        if (!map[name]) continue;
        // clips in an extra storage account can't be trashed from here: _deleted.json hides them,
        // and tools/upload.py frees their space on its next run
        try { await driveWrite(`${API}/${map[name]}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) }); }
        catch (e) { if (!/40[34]/.test(e.message)) throw e; }
        delete map[name];
      }
      const cache = await caches.open(CACHE);
      await cache.delete("/drive-cache/" + id + ".mp4"); await cache.delete("/drive-cache/" + id + ".jpg");
    },
  };

  // ---------- signed-in friends: Google sign-in → the gatekeeper script → link-shared files ----------
  // Friends never get access to your Drive: the script checks who they are, hands back a 30-day
  // session and the list of clip files, and the files stream from their share links.
  const LOGIN_SCOPE = "openid email";
  let session = null;
  try {
    const s = JSON.parse(localStorage.getItem("shua-session") || "null");
    if (s && s.exp > Date.now()) session = s;
  } catch (e) { /* ignore */ }
  let sharedFiles = null;
  try { sharedFiles = JSON.parse(localStorage.getItem("shua-files") || "null"); } catch (e) { /* ignore */ }
  let filesFresh = false;

  async function script(params) {
    const q = new URLSearchParams(params);
    if (session) q.set("s", session.s);
    const r = await fetch(cfg.scriptUrl + "?" + q);
    if (!r.ok) throw new Error("服务器 " + r.status);
    const j = await r.json();
    if (j.error === "login") {
      session = null; localStorage.removeItem("shua-session");
      throw new Error("登录已过期，请重新登录");
    }
    if (j.error) throw new Error(j.error);
    return j;
  }
  // the file list: the copy saved on this phone answers at once; a fresh one is fetched in the background
  let mapLoading = null;
  function refreshMap() {
    if (!mapLoading) mapLoading = script({ a: "files" }).then((j) => {
      sharedFiles = j.files; filesFresh = true;
      localStorage.setItem("shua-files", JSON.stringify(sharedFiles));
      return sharedFiles;
    }).finally(() => { mapLoading = null; });
    return mapLoading;
  }
  async function sharedMap() {
    if (sharedFiles) { if (!filesFresh) refreshMap().catch(() => {}); return sharedFiles; }
    return refreshMap();
  }
  async function fileId(name) {
    const map = await sharedMap();
    if (map[name]) return map[name];
    const fresh = filesFresh ? map : await refreshMap();   // a file newer than the saved list
    if (!fresh[name]) throw new Error("缺少文件 " + name);
    return fresh[name];
  }
  // Anonymous downloads of shared files get blocked as "automated traffic", so downloads are signed in
  // with a 1-hour pass for a robot account that can only read the video folder (handed out by the script).
  let pass = null;
  try { pass = JSON.parse(localStorage.getItem("shua-pass") || "null"); } catch (e) { /* ignore */ }
  let passLoading = null;
  async function readerPass(force) {
    if (!force && pass && pass.exp > Date.now() + 5 * 60000) return pass.token;  // ≥5 min left: enough for a clip
    if (!passLoading) passLoading = script({ a: "pass" }).then((p) => {
      pass = p; localStorage.setItem("shua-pass", JSON.stringify(pass)); return pass.token;
    }).finally(() => { passLoading = null; });
    return passLoading;
  }
  async function download(id) {
    let r = await fetch(`${API}/${id}?alt=media`, { headers: { Authorization: "Bearer " + (await readerPass()) } });
    if (r.status === 401 || r.status === 403) r = await fetch(`${API}/${id}?alt=media`, { headers: { Authorization: "Bearer " + (await readerPass(true)) } });
    if (!r.ok) throw new Error("下载 " + r.status);
    return r;
  }

  let streamOk = null;
  function canStream() {
    if (streamOk === null) streamOk = navigator.serviceWorker && navigator.serviceWorker.controller
      ? fetch("stream/ping").then((r) => r.status === 204).catch(() => false) : Promise.resolve(false);
    return streamOk;
  }
  // get the pass and the file list moving as soon as the app opens
  if (session && cfg.scriptUrl) { readerPassSoon(); }
  function readerPassSoon() { setTimeout(() => { readerPass().catch(() => {}); if (!filesFresh) refreshMap().catch(() => {}); }, 0); }

  async function sharedFile(name, kind) {
    const cache = await caches.open(CACHE);
    const key = "/drive-cache/" + name;
    let hit = await cache.match(key);
    if (kind === "json") {
      const fetchJson = async () => {
        const j = await (await download(await fileId(name))).json();
        await cache.put(key, new Response(JSON.stringify(j), { headers: { "Content-Type": "application/json" } }));
        return j;
      };
      // saved copy first (instant), fresh copy for next time; first time ever: wait for it
      if (hit && name !== "_deleted.json") { fetchJson().catch(() => {}); return hit.json(); }
      try { return await fetchJson(); } catch (e) { if (hit) return hit.json(); throw e; }
    }
    if (!hit) {
      const blob = await (await download(await fileId(name))).blob();
      const type = name.endsWith(".jpg") ? "image/jpeg" : "video/mp4";
      await cache.put(key, new Response(blob, { headers: { "Content-Type": type } }));
      if (name.endsWith(".mp4")) {
        const keys = (await cache.keys()).filter((k) => k.url.endsWith(".mp4"));
        for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CACHED_VIDEOS))) await cache.delete(k);
      }
      hit = await cache.match(key);
    }
    return URL.createObjectURL(await hit.blob());
  }

  const shared = {
    name: "Google 登录",
    needsSignIn: () => !session,
    isOwner: () => !!(session && session.owner),
    account: () => (session && session.email) || "Google 账号",
    async signIn() {
      const at = await requestToken("select_account", LOGIN_SCOPE);
      const j = await script({ a: "login", at });
      session = { s: j.session, owner: !!j.owner, email: j.email || "", exp: Date.now() + (j.days - 1) * 864e5 };
      localStorage.setItem("shua-session", JSON.stringify(session));
      // the sign-in pass was only needed to prove who you are
      token = null; localStorage.removeItem("shua-token");
      return session;
    },
    signOut() {
      session = null; sharedFiles = null; filesFresh = false;
      localStorage.removeItem("shua-session"); localStorage.removeItem("shua-files"); localStorage.removeItem("shua-pass"); pass = null;
    },
    // only clips whose video is already on Drive (uploads run in the background on the PC)
    async catalog() {
      const [cat, map] = await Promise.all([sharedFile("catalog.json", "json"), sharedMap()]);
      return { ...cat, clips: cat.clips.filter((c) => map[c.id + ".mp4"] && map[c.id + ".json"]) };
    },
    clip: (id) => sharedFile(id + ".json", "json"),
    // stream through the service worker when it can (plays after the first second has arrived);
    // otherwise download the whole file first
    async videoUrl(id) {
      const name = id + ".mp4";
      const hit = await (await caches.open(CACHE)).match("/drive-cache/" + name);
      if (hit) return URL.createObjectURL(await hit.blob());
      if (await canStream()) return new URL(`stream/${await fileId(name)}?t=${encodeURIComponent(await readerPass())}`, location.href).href;
      return sharedFile(name, "blob");
    },
    thumbUrl: (id) => sharedFile(id + ".jpg", "blob"),
    async deletedIds() {
      try { return await sharedFile("_deleted.json", "json"); } catch (e) { return []; }
    },
    // only the owner can remove clips from Drive; for friends the clip just disappears on their phone
    async trash(id) {
      if (!this.isOwner()) return "local";
      await writeToken();
      await drive.trash(id);
      filesFresh = false;
      return "drive";
    },
    userStats: () => script({ a: "stats" }),
    // Drive space, written by tools/upload.py after each upload
    storage: () => sharedFile("_storage.json", "json"),
  };

  const forceDrive = new URLSearchParams(location.search).has("drive");
  window.ShuaSource = isLocal && !forceDrive ? local : cfg.scriptUrl ? shared : drive;
})();
