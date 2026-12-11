// 刷中文 gatekeeper: runs in the owner's Google account as a web app.
// Anyone who signs in with Google gets a 30-day session and the list of clip files;
// they never get access to the owner's Drive. The owner also sees how many people use the app.
// Only a hash of each user's email and the first / last day they opened the app are stored.

const FOLDER = "ShuaZhongwen";
const CLIENT_ID = "__CLIENT_ID__";
const SESSION_DAYS = 30;
const READER = "shua-reader@shua-zhongwen.iam.gserviceaccount.com"; // robot that can only read the video folder
const OPEN_TO_ALL = true;          // false: only emails listed in the ALLOW script property (comma separated)

function doGet(e) {
  const p = e.parameter || {};
  try {
    if (p.a === "login") return json(login(p.at));
    const who = checkSession(p.s);
    if (!who) return json({ error: "login" });
    seen(who.h);
    if (p.a === "files") return json({ files: fileMap(p.fresh === "1") });
    if (p.a === "pass") return json(readerPass());
    if (p.a === "stats") return json(who.o ? userStats() : { error: "owner only" });
    return json({ error: "unknown action" });
  } catch (err) {
    return json({ error: String(err && err.message || err) });
  }
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- sign-in: a Google pass (email scope only) in, a signed 30-day session out ----------
function login(at) {
  if (!at) throw new Error("no token");
  const r = UrlFetchApp.fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(at), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error("bad token");
  const t = JSON.parse(r.getContentText());
  if (t.aud !== CLIENT_ID && t.azp !== CLIENT_ID) throw new Error("wrong app");
  if (!t.email || String(t.email_verified) !== "true") throw new Error("email not verified");
  if (Number(t.expires_in) <= 0) throw new Error("token expired");
  const email = String(t.email).toLowerCase();
  const owner = email === Session.getEffectiveUser().getEmail().toLowerCase();
  if (!OPEN_TO_ALL && !owner) {
    const allow = (PropertiesService.getScriptProperties().getProperty("ALLOW") || "").toLowerCase().split(",").map((s) => s.trim());
    if (allow.indexOf(email) < 0) throw new Error("not invited");
  }
  const h = hash(email);
  seen(h);
  const body = Utilities.base64EncodeWebSafe(JSON.stringify({ h: h, o: owner ? 1 : 0, x: Date.now() + SESSION_DAYS * 864e5 }));
  // the email goes back only to the person who just signed in, so the app can show who is logged in
  return { session: body + "." + sign(body), owner: owner, email: email, days: SESSION_DAYS };
}

function checkSession(s) {
  if (!s || s.indexOf(".") < 0) return null;
  const parts = s.split(".");
  if (sign(parts[0]) !== parts[1]) return null;
  const d = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  return d.x > Date.now() ? d : null;
}

function secret() {
  const props = PropertiesService.getScriptProperties();
  let k = props.getProperty("SECRET");
  if (!k) { k = Utilities.getUuid() + Utilities.getUuid(); props.setProperty("SECRET", k); }
  return k;
}
function sign(body) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, secret())).replace(/=+$/, "");
}
function hash(email) {
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email + "|" + secret());
  return b.slice(0, 9).map((x) => ((x + 256) % 256).toString(16).padStart(2, "0")).join("");
}

// ---------- user count: first and last day per (hashed) user, nothing else ----------
function today() { return Utilities.formatDate(new Date(), "Asia/Jakarta", "yyyy-MM-dd"); }
function seen(h) {
  const props = PropertiesService.getScriptProperties(), key = "u_" + h, d = today();
  const cur = props.getProperty(key);
  if (cur && cur.slice(-10) === d) return;
  props.setProperty(key, (cur ? cur.slice(0, 10) : d) + "," + d);
}
function userStats() {
  const all = PropertiesService.getScriptProperties().getProperties();
  const d = today(), week = Utilities.formatDate(new Date(Date.now() - 6 * 864e5), "Asia/Jakarta", "yyyy-MM-dd");
  let total = 0, todayN = 0, weekN = 0, newToday = 0;
  Object.keys(all).forEach((k) => {
    if (k.indexOf("u_") !== 0) return;
    const [first, last] = all[k].split(",");
    total++;
    if (last === d) todayN++;
    if (last >= week) weekN++;
    if (first === d) newToday++;
  });
  return { total: total, today: todayN, week: weekN, newToday: newToday };
}

// ---------- the clip files: name -> Drive id, cached for 10 minutes ----------
function fileMap(fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    const n = Number(cache.get("fm_n") || 0);
    if (n) {
      const parts = cache.getAll(Array.from({ length: n }, (_, i) => "fm_" + i));
      if (Object.keys(parts).length === n) return JSON.parse(Array.from({ length: n }, (_, i) => parts["fm_" + i]).join(""));
    }
  }
  const folders = DriveApp.getRootFolder().getFoldersByName(FOLDER); // yours, not the extra folders shared with you
  if (!folders.hasNext()) throw new Error("folder not found");
  const main = folders.next(), map = {};
  const add = (folder) => { const it = folder.getFiles(); while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) map[f.getName()] = f.getId(); } };
  add(main);
  // extra storage accounts: tools/upload.py lists their folders (shared read-only with you) in _folders.json
  if (map["_folders.json"]) {
    const extra = JSON.parse(DriveApp.getFileById(map["_folders.json"]).getBlob().getDataAsString() || "[]");
    extra.forEach((id) => { try { add(DriveApp.getFolderById(id)); } catch (e) { /* folder gone or unshared */ } });
  }
  const s = JSON.stringify(map), chunks = {}, size = 90000;
  let n = 0;
  for (let i = 0; i < s.length; i += size) chunks["fm_" + n++] = s.slice(i, i + size);
  chunks.fm_n = String(n);
  cache.putAll(chunks, 600);
  return map;
}

// ---------- download pass: a 1-hour, read-only token for the robot account ----------
// Anonymous downloads of shared files get blocked as "automated traffic"; signed-in ones don't.
// The robot can see only the ShuaZhongwen folder (shared with it as viewer), so its pass opens nothing else.
function readerPass() {
  // ask again for the Google Cloud permission if it was left unticked (no-op once granted)
  ScriptApp.requireScopes(ScriptApp.AuthMode.FULL, ["https://www.googleapis.com/auth/cloud-platform"]);
  const cache = CacheService.getScriptCache();
  const hit = cache.get("pass");
  if (hit) return JSON.parse(hit);
  const r = UrlFetchApp.fetch("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + READER + ":generateAccessToken", {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ scope: ["https://www.googleapis.com/auth/drive.readonly"], lifetime: "3600s" }),
  });
  if (r.getResponseCode() !== 200) throw new Error("pass " + r.getResponseCode() + " " + r.getContentText().slice(0, 200));
  const t = JSON.parse(r.getContentText());
  const out = { token: t.accessToken, exp: Date.parse(t.expireTime) };
  cache.put("pass", JSON.stringify(out), 50 * 60);   // hand the same pass to everyone for 50 minutes
  return out;
}

// check which permissions the script has (run from the editor)
function grantedScopes() {
  Logger.log(UrlFetchApp.fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + ScriptApp.getOAuthToken()).getContentText());
}
