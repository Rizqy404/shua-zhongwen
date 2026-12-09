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

  async function authToken() {
    if (token && Date.now() < tokenExp) return token;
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
    const q = encodeURIComponent(`name='${cfg.driveFolderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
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
    const map = await fileMap();
    if (!map[name]) throw new Error("Drive 缺少文件 " + name);
    const url = `${API}/${map[name]}?alt=media`;
    if (kind === "json") return driveFetch(url);
    // videos and thumbnails: keep a copy on the phone so replays and offline viewing are instant
    const cache = await caches.open(CACHE);
    const key = "/drive-cache/" + name;
    let hit = await cache.match(key);
    if (!hit) {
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
    needsSignIn: () => !token || Date.now() >= tokenExp,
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
      const map = await fileMap();
      return map["_deleted.json"] ? driveFetch(`${API}/${map["_deleted.json"]}?alt=media`) : [];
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
        await driveWrite(`${API}/${map[name]}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
        delete map[name];
      }
      const cache = await caches.open(CACHE);
      await cache.delete("/drive-cache/" + id + ".mp4"); await cache.delete("/drive-cache/" + id + ".jpg");
    },
  };

  const forceDrive = new URLSearchParams(location.search).has("drive");
  window.ShuaSource = isLocal && !forceDrive ? local : drive;
})();
