// 刷中文 — a swipe feed of short Chinese videos with study tools and a daily limit.
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const src = window.ShuaSource;
  const store = {
    get: (k, d) => { try { const v = JSON.parse(localStorage.getItem("shua-" + k)); return v ?? d; } catch (e) { return d; } },
    set: (k, v) => localStorage.setItem("shua-" + k, JSON.stringify(v)),
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const today = () => new Date().toLocaleDateString("sv");

  // ---------- settings, usage, saved ----------
  const settings = Object.assign({ limit: 30, en: true, py: true, speed: 1, pauseEach: false, autoResume: true, mix: "fit", subSize: 1, hiHsk: true, hiGram: true }, store.get("settings", {}));
  const SUB_SIZES = [[0.8, "小"], [1, "中"], [1.2, "大"], [1.4, "特大"]];
  const applySubSize = () => document.documentElement.style.setProperty("--sub", settings.subSize);
  applySubSize();
  let usage = store.get("usage", { date: today(), sec: 0, bonus: 0 });
  if (usage.date !== today()) usage = { date: today(), sec: 0, bonus: 0 };
  let saved = store.get("saved", []);
  const seen = new Set(store.get("seen", []));

  // ---------- what you know: drives the level-based feed ----------
  // words[w] = { t: times tapped, x: times heard without tapping, k: true/false once decided }
  const words = store.get("words", {});
  const LEVELS = [[0, "零基础"], [1, "HSK 1"], [2, "HSK 2"], [3, "HSK 3"], [4, "HSK 4"], [5, "HSK 5"], [6, "HSK 6"], [7, "HSK 7-9"]];
  const KNOWN_AFTER = 5; // heard this many times without tapping = known
  let wordsDirty = false;
  function isKnown(w, h) {
    const st = words[w];
    if (st && st.k !== undefined) return st.k;
    if (st && st.x >= KNOWN_AFTER) return true;
    return h <= (settings.level ?? 0);
  }
  function markWord(w, patch) { words[w] = Object.assign(words[w] || {}, patch); wordsDirty = true; }
  function heardSentence(seg) {
    seg.words.forEach((w) => { if (w.h && words[w.w]?.k !== false) markWord(w.w, { x: (words[w.w]?.x || 0) + 1 }); });
  }
  function coverage(meta) {
    const v = meta.v || [];
    return v.length ? v.filter(([w, h]) => isKnown(w, h)).length / v.length : 1;
  }
  // best around 85-95% known; too hard counts against a clip more than too easy
  function difficultyScore(cov) { return cov < 0.85 ? (0.85 - cov) * 2 : cov > 0.95 ? cov - 0.95 : 0; }
  function levelName(l) { return l >= 8 ? "超纲" : (LEVELS.find((x) => x[0] === l) || [0, "HSK " + l])[1]; }
  function badge(card) {
    const cov = coverage(card.meta), b = $(".lvl", card.el);
    b.textContent = `${levelName(card.meta.level || 0)} · 认识 ${Math.round(cov * 100)}%`;
    b.className = "lvl " + (cov < 0.85 ? "hard" : cov > 0.95 ? "easy" : "good");
  }

  // ---------- grammar patterns: [pattern in the sentence, marker words to colour, name, meaning] ----------
  const GRAMMAR = [
    [/虽然.*(但是|但|可是|却)/, ["虽然", "但是", "但", "可是", "却"], "虽然…但是…", "although … (still) …"],
    [/因为.*所以/, ["因为", "所以"], "因为…所以…", "because … so …"],
    [/不但.*(而且|还|也)/, ["不但", "而且"], "不但…而且…", "not only … but also …"],
    [/不仅.*(而且|还|也)/, ["不仅", "而且"], "不仅…而且…", "not only … but also …"],
    [/(如果|要是|假如).*就/, ["如果", "要是", "假如", "就"], "如果…就…", "if … then …"],
    [/只要.*就/, ["只要", "就"], "只要…就…", "as long as … then …"],
    [/只有.*才/, ["只有", "才"], "只有…才…", "only if … (then) …"],
    [/(无论|不管).*(都|也)/, ["无论", "不管", "都"], "无论/不管…都…", "no matter … always …"],
    [/即使.*也/, ["即使", "也"], "即使…也…", "even if … still …"],
    [/哪怕.*也/, ["哪怕", "也"], "哪怕…也…", "even if … still …"],
    [/除了.*(以外|之外)?.*(都|也|还)/, ["除了", "以外", "之外"], "除了…以外…", "apart from …"],
    [/一边.*一边/, ["一边"], "一边…一边…", "doing two things at once"],
    [/越来越/, ["越来越"], "越来越…", "more and more …"],
    [/越.*越/, ["越"], "越…越…", "the more … the more …"],
    [/一.{1,6}就/, ["一", "就"], "一…就…", "as soon as …"],
    [/不是.*而是/, ["不是", "而是"], "不是…而是…", "not … but rather …"],
    [/与其.*不如/, ["与其", "不如"], "与其…不如…", "rather than … better to …"],
    [/宁可.*也/, ["宁可", "宁愿"], "宁可…也…", "would rather … than …"],
    [/既.*又/, ["既", "又"], "既…又…", "both … and …"],
    [/又.*又/, ["又"], "又…又…", "both … and …"],
    [/连.*(都|也)/, ["连"], "连…都/也…", "even …"],
    [/先.*(再|然后)/, ["先", "再", "然后"], "先…再/然后…", "first … then …"],
    [/(快要|就要|快).*了/, ["快要", "就要"], "快要…了", "about to …"],
    [/是.{1,12}的/, [], "是…的", "stresses when/where/how something happened"],
    [/把/, ["把"], "把 字句", "把 + object + verb: doing something to the object"],
    [/被/, ["被"], "被 字句", "passive: … is (done) by …"],
    [/比/, ["比"], "比 比较句", "A 比 B + adjective: A is more … than B"],
    [/(跟|和|像).*一样/, ["一样"], "跟…一样", "the same as …"],
    [/得/, ["得"], "V + 得 + 程度", "how well/much an action is done"],
    [/过/, ["过"], "V + 过", "have done before (experience)"],
    [/正在|在.{0,4}呢/, ["正在"], "正在…（呢）", "in the middle of doing"],
    [/对.*来说/, ["来说"], "对…来说", "as far as … is concerned"],
    [/为了/, ["为了"], "为了…", "in order to …"],
    [/甚至/, ["甚至"], "甚至", "even; so far as to"],
    [/难道/, ["难道"], "难道…吗", "rhetorical: surely not …?"],
    [/(其实|原来|竟然|居然|终于|差点儿|差点)/, ["其实", "原来", "竟然", "居然", "终于", "差点儿", "差点"], "语气副词", "attitude adverb: actually / it turns out / unexpectedly / finally / almost"],
  ];
  function grammarOf(seg) {
    const hits = [], marks = new Set();
    for (const [re, keys, name, en] of GRAMMAR) {
      if (!re.test(seg.zh)) continue;
      const mine = [];
      seg.words.forEach((w, i) => { if (keys.some((k) => k.length === 1 ? w.w === k : w.w.includes(k))) mine.push(i); });
      if (keys.length && !mine.length) continue;  // e.g. 得 inside 觉得 is not the V得 pattern
      hits.push([name, en]); mine.forEach((i) => marks.add(i));
      if (hits.length >= 3) break;
    }
    return { hits, marks };
  }

  // ---------- not interested: hidden for 14 days, or deleted for good ----------
  const HIDE_DAYS = 14;
  const hiddenUntil = store.get("hidden", {});   // id -> time it comes back
  const deleted = new Set(store.get("deleted", []));
  for (const id in hiddenUntil) if (hiddenUntil[id] < Date.now()) delete hiddenUntil[id];
  store.set("hidden", hiddenUntil);
  const isOut = (id) => deleted.has(id) || (hiddenUntil[id] || 0) > Date.now();

  // ---------- stats: what you watch, for how long, when; kept per day so it can be analysed later ----------
  const stats = store.get("stats", { days: {}, clips: {} });
  function statDay() {
    const k = today();
    return stats.days[k] || (stats.days[k] = { open: 0, watch: 0, swipes: 0, done: 0, hours: Array(24).fill(0), creators: {} });
  }
  const saveStats = () => store.set("stats", stats);

  // ---------- watched: a round ✓ on clips you've seen before, so a repeat reads as review ----------
  const views = store.get("views", {});
  function showWatched(card) {
    const n = views[card.meta.id] || (seen.has(card.meta.id) ? 1 : 0), w = $(".watched", card.el);
    w.classList.toggle("hidden", !n);
    $("span", w).textContent = n > 1 ? "×" + n : "✓";
    w.title = n ? `看过 ${n} 次：这是复习` : "";
  }
  function markWatched(card) {
    if (card.countedView) return;
    card.countedView = true;
    seen.add(card.meta.id); store.set("seen", [...seen]);
    statDay().done++;
    views[card.meta.id] = (views[card.meta.id] || 0) + 1; store.set("views", views);
  }

  // ---------- For You: learns on this phone what you like, per creator and per topic ----------
  // taste[key] = { v: running score (-3 … +3), n: how many signals }; keys "c:<creator>" and "t:<topic>"
  const taste = store.get("taste", {});
  const lastSeen = store.get("lastSeen", {});   // id -> time of your last visit
  const TOPICS = [["袁温暖", "情感语录"], ["一句心理", "心理测试"], ["心理", "心理测试"], ["印尼小惠", "印尼语言文化"],
    ["曜林", "印尼实地"], ["印尼", "印尼实地"], ["ggsgamer", "中文教学"], ["拾光故事", "故事短剧"], ["徐狮虎", "故事短剧"]];
  const topicOf = (meta) => (TOPICS.find(([k]) => (meta.creator || "").includes(k)) || [0, meta.creator || "?"])[1];
  const interest = (key) => { const t = taste[key]; return t ? t.v * Math.min(1, t.n / 2) : 0; }; // trust grows with signals
  let tasteDirty = false;
  function feel(meta, sig) {  // sig: -3 (deleted) … +2 (watched again)
    for (const key of ["c:" + meta.creator, "t:" + topicOf(meta)]) {
      const t = taste[key] || (taste[key] = { v: 0, n: 0 });
      t.v = Math.max(-3, Math.min(3, t.v * 0.8 + sig * 0.6)); t.n++;
    }
    tasteDirty = true;
  }
  // what one visit to a clip says about it
  function judgeVisit(card) {
    const sec = card.visitSec || 0, d = card.video.duration || card.meta.duration || 30, f = sec / d;
    card.visitSec = 0;
    if (!card.clip) return;                         // never loaded (fast scroll past)
    lastSeen[card.meta.id] = Date.now();
    if (sec < 3 && f < 0.15) feel(card.meta, -1);   // swiped away right away
    else if (f >= 1.1) feel(card.meta, 2);          // watched more than once
    else if (f >= 0.6) feel(card.meta, 1);          // watched most of it
    else if (f >= 0.25) feel(card.meta, 0.2);
    else feel(card.meta, -0.4);
  }
  function saveTaste() {
    if (!tasteDirty) return;
    tasteDirty = false;
    store.set("taste", taste); store.set("lastSeen", lastSeen);
  }
  setInterval(saveTaste, 10000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { if (active) judgeVisit(active); saveTaste(); } });

  // the next clips are picked while you scroll, so the feed follows what you just did.
  // 1. choose an account: the more you like it, the more often it comes (a clear favourite gets ~70-80%);
  //    1 in 6 picks explores an account you have hardly tried, so new favourites can show up
  // 2. within it, an unseen clip that suits your level; a clip you've seen comes back only when
  //    every clip has been watched (oldest first)
  const EXPLORE = 1 / 6;
  let pool = [], allClips = [], inFeed = new Set(), mixMode = "fit", newest = 0;
  const pull = (creator, sample) => Math.exp(1.2 * interest("c:" + creator) + 0.6 * interest("t:" + topicOf(sample)));
  function clipScore(c) {
    const fit = mixMode === "fit" ? -1.5 * difficultyScore(coverage(c)) : 0;
    const isNew = newest - Date.parse(c.date) < 3 * 864e5 ? 0.3 : 0;
    return fit + isNew + Math.random() * 0.5;
  }
  // a creator you like whose clips you've all seen: say so once, then replay theirs (oldest first)
  const LIKED_ENOUGH = 0.5, toldDone = new Set(), shownAt = new Map();
  function pickNext() {
    if (!pool.length) return null;
    const by = new Map();
    pool.forEach((c) => { if (!by.has(c.creator)) by.set(c.creator, []); by.get(c.creator).push(c); });
    const isFresh = (c) => !seen.has(c.id) && !inFeed.has(c.id);
    const unseenOf = (k) => by.get(k).filter(isFresh);
    const anyUnseen = pool.some(isFresh);
    // accounts in the running: ones with unseen clips, plus finished ones you like (to replay)
    let creators = [...by.keys()].filter((k) => unseenOf(k).length || !anyUnseen || interest("c:" + k) > LIKED_ENOUGH);
    let who;
    if (mixMode === "all") who = creators[Math.floor(Math.random() * creators.length)];
    else {
      // even a favourite leaves at least 2 of every 10 clips to other accounts
      const last10 = cards.slice(-10).map((k) => k.meta.creator);
      const capped = creators.filter((k) => last10.filter((x) => x === k).length < 8);
      if (capped.length) creators = capped;
      const explore = Math.random() < EXPLORE && creators.length > 1;
      // explore: accounts you've hardly tried (or liked but seen little of) come first; ones you skip stay rare
      const tried = (k) => (taste["c:" + k] || { n: 0 }).n;
      const w = creators.map((k) => explore
        ? (unseenOf(k).length ? (interest("c:" + k) < -1 ? 0.1 : 1 + Math.max(0, interest("c:" + k))) / (1 + tried(k)) : 0)
        : pull(k, by.get(k)[0]));
      if (!w.some((x) => x > 0)) w.fill(1);
      let r = Math.random() * w.reduce((x, y) => x + y, 0);
      who = creators.find((k, i) => (r -= w[i]) <= 0) || creators[creators.length - 1];
    }
    const fresh = unseenOf(who);
    let pick;
    if (fresh.length) pick = fresh.reduce((best, c) => { const v = clipScore(c); return v > best[1] ? [c, v] : best; }, [null, -1e9])[0];
    else {
      const recent = new Set(cards.slice(-10).map((k) => k.meta.id));
      const when = (c) => Math.max(lastSeen[c.id] || 0, shownAt.get(c.id) || 0);
      const opts = by.get(who).filter((c) => !recent.has(c.id));
      pick = (opts.length ? opts : by.get(who)).sort((x, y) => when(x) - when(y))[0];
      pick = Object.assign({}, pick, { replay: true });
    }
    inFeed.add(pick.id); shownAt.set(pick.id, Date.now() + cards.length);
    return pick;
  }

  function extendFeed(n) {
    for (let i = 0; i < n; i++) {
      const c = pickNext(); if (!c) break;
      const card = makeCard(c, cards.length);
      cards.push(card); feedIO.observe(card.el); nearIO.observe(card.el);
    }
  }

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.remove("hidden");
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add("hidden"), 1800);
  }

  // ---------- tabs ----------
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showScreen(b.dataset.screen)));
  function showScreen(name) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === "screen-" + name));
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.screen === name));
    if (name !== "feed" && active) active.video.pause();
    if (name === "saved") renderSaved();
    if (name === "settings") renderSettings();
    if (name === "stats") renderStats();
  }

  // ---------- feed ----------
  const feed = $("#feed");
  const cards = [];
  let active = null;

  async function start() {
    if (src.needsSignIn()) return showEmpty(src.isOwner ? "用 Google 账号登录，就可以开始刷视频。" : "登录你的 Google 账号，读取 Drive 里的视频。", true);
    let cat;
    try { cat = await src.catalog(); } catch (e) { return showEmpty("读取视频目录失败：" + e.message, src.signIn); }
    $("#empty").classList.add("hidden");
    // clips deleted on any phone are listed on Drive; leave them out everywhere (checked in the background)
    src.deletedIds().then((ids) => {
      const fresh = ids.filter((id) => !deleted.has(id));
      if (!fresh.length) return;
      fresh.forEach((id) => deleted.add(id)); store.set("deleted", [...deleted]);
      pool = pool.filter((c) => !deleted.has(c.id));
      for (const k of cards.filter((k) => deleted.has(k.meta.id) && k.index > (active ? active.index : -1))) {   // quietly, ahead of you
        k.video.removeAttribute("src"); k.el.remove(); cards.splice(cards.indexOf(k), 1);
      }
      cards.forEach((c, i) => { c.index = i; });
    }).catch(() => { /* offline: use the local list */ });
    // catalog v2 lists a clip's words grouped by level ("我 你", "朋友 …", …); v1 had [word, level] pairs
    cat.clips.forEach((c) => {
      if (typeof (c.v && c.v[0]) === "string") c.v = c.v.flatMap((g, i) => (g ? g.split(" ").map((w) => [w, i + 1]) : []));
    });
    // 视频难度: fit = your level first; easy / hard = the 40% of clips easiest / hardest for you
    // (relative, so it works from 零基础 to HSK 7-9); all = no ordering
    const mix = settings.mix || "fit";
    pool = cat.clips.filter((c) => !isOut(c.id));
    allClips = cat.clips;
    if (mix === "easy" || mix === "hard") {
      const ease = (c) => coverage(c) * 10 - (c.level || 0) / 10; // more known words first, then lower HSK level
      pool.sort((a, b) => ease(b) - ease(a));
      const n = Math.max(10, Math.round(pool.length * 0.4));
      pool = mix === "easy" ? pool.slice(0, n) : pool.slice(-n);
    }
    if (!pool.length) return showEmpty("没有可以看的视频了（都隐藏或删除了）。可以在设置里恢复隐藏的视频。");
    if (active) judgeVisit(active);
    feed.innerHTML = "";
    cards.length = 0;
    inFeed = new Set(); mixMode = mix;
    newest = Math.max(...pool.map((c) => Date.parse(c.date) || 0));
    extendFeed(6);
  }
  const feedIO = new IntersectionObserver((ents) => ents.forEach((e) => { if (e.isIntersecting) activate(e.target._card); }), { root: feed, threshold: 0.6 });
  // covers only for cards near the screen, so hundreds of clips don't mean hundreds of Drive requests
  const nearIO = new IntersectionObserver((ents) => ents.forEach((e) => {
    if (!e.isIntersecting) return;
    nearIO.unobserve(e.target);
    const card = e.target._card;
    src.thumbUrl(card.meta.id).then((u) => { if (!card.video.poster) card.video.poster = u; }).catch(() => {});
  }), { root: feed, rootMargin: "200% 0px" });

  // the 1-hour Google pass ran out: the next tap renews it (no account picker), then loading continues
  window.addEventListener("shua-need-tap", () => {
    clearTimeout(window.tapHintT);
    window.tapHintT = setTimeout(() => toast("点一下屏幕继续加载新视频"), 300);
    document.querySelectorAll(".loading").forEach((l) => { if (!l.classList.contains("hidden")) l.textContent = "点一下屏幕继续加载"; });
  });
  window.addEventListener("shua-renewed", () => {
    document.querySelectorAll(".loading").forEach((l) => { if (l.textContent.startsWith("点一下")) l.textContent = "加载中…"; });
    if (!cards.length) start();
  });

  function showEmpty(msg, withSignIn) {
    const el = $("#empty");
    el.innerHTML = `<p>${esc(msg)}</p>` + (withSignIn ? `<button class="pill" id="empty-signin">用 Google 登录</button>` : "");
    el.classList.remove("hidden");
    const b = $("#empty-signin");
    if (b) b.onclick = () => src.signIn().then(start).catch((e) => toast(e.message));
  }

  function makeCard(meta, index) {
    const el = document.createElement("section");
    el.className = "card";
    // short-video layout: video fills the card, study tools on a right-hand rail,
    // subtitles + sentence controls in a bottom panel over a gradient
    el.innerHTML = `
      <video playsinline webkit-playsinline preload="none"></video>
      <div class="tap-zone"></div>
      <div class="big-play hidden">▶</div><div class="loading">加载中…</div>
      <div class="watched hidden" title="看过：这是复习"><span>✓</span></div>
      <aside class="rail">
        <button data-a="more" title="更多：收藏、跟读、速度、字幕、高亮、不想看"><span class="ic">⋯</span><small>更多</small></button>
      </aside>
      <div class="panel">
        <div class="meta"><span class="lvl"></span><b>@${esc(meta.creator)}</b> ${esc(meta.title)}</div>
        <div class="subs">
          <div class="sub prev"></div>
          <div class="sub cur"></div>
          <div class="gram hidden"></div>
          <div class="en"></div>
        </div>
        <div class="transport">
          <button data-a="prev" title="上一句"><span class="ic">⏮</span><small>上句</small></button>
          <button data-a="back2" title="后退 2 秒"><span class="ic">↺</span><small>2秒</small></button>
          <button data-a="play" class="play" title="播放/暂停"><span class="ic">▶</span></button>
          <button data-a="fwd2" title="前进 2 秒"><span class="ic">↻</span><small>2秒</small></button>
          <button data-a="next" title="下一句"><span class="ic">⏭</span><small>下句</small></button>
        </div>
      </div>
      <div class="progress"><div class="progress-bar"></div></div>
      <div class="rec hidden"><div class="rec-bar"></div><span class="rec-label"></span></div>`;
    feed.appendChild(el);
    const card = { el, meta, index, video: $("video", el), clip: null, seg: -1, loop: false, loaded: false };
    el._card = card;
    badge(card);
    showWatched(card);
    // the rail sits just above the subtitle panel, whose height changes with each sentence
    const panel = $(".panel", el);
    new ResizeObserver(() => el.style.setProperty("--panel-h", panel.offsetHeight + "px")).observe(panel);

    $(".tap-zone", el).addEventListener("click", () => togglePlay(card));
    $(".big-play", el).addEventListener("click", () => togglePlay(card));
    card.video.addEventListener("play", () => { $(".big-play", el).classList.add("hidden"); setIcon($('[data-a="play"]', el), "❚❚"); });
    card.video.addEventListener("pause", () => { $(".big-play", el).classList.remove("hidden"); setIcon($('[data-a="play"]', el), "▶"); });
    card.video.addEventListener("ended", () => markWatched(card));
    card.video.addEventListener("loadedmetadata", () => {
      const v = card.video; el.classList.toggle("wide", v.videoWidth / v.videoHeight > 0.8);
    });
    el.addEventListener("click", (e) => {
      const b = e.target.closest(".rail button, .transport button"); if (b) control(card, b.dataset.a, b);
    });
    $(".progress", el).addEventListener("click", (e) => {
      const v = card.video, r = e.currentTarget.getBoundingClientRect();
      if (!v.duration || !card.clip) return;
      v.currentTime = v.duration * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (card.clip.segments.length) renderSub(card, segAt(card.clip, v.currentTime));
    });
    $(".cur", el).addEventListener("click", (e) => { const w = e.target.closest("[data-wi]"); if (w) wordPopup(card, +w.dataset.wi); });
    $(".en", el).addEventListener("click", () => $(".en", el).classList.toggle("reveal"));
    return card;
  }

  async function loadCard(card) {
    if (card.loaded) return;
    card.loaded = true;
    try {
      const [clip, url] = await Promise.all([src.clip(card.meta.id), src.videoUrl(card.meta.id)]);
      card.clip = clip;
      card.video.src = url;
      card.video.preload = "auto";
      const ready = () => $(".loading", card.el).classList.add("hidden");
      card.video.addEventListener("canplay", ready, { once: true });
      card.video.addEventListener("playing", ready, { once: true });
      renderSub(card, 0);
    } catch (e) {
      card.loaded = false;
      $(".loading", card.el).textContent = "加载失败，点这里重试";
      $(".loading", card.el).onclick = () => { $(".loading", card.el).textContent = "加载中…"; loadCard(card).then(() => activate(card)); };
    }
  }

  async function activate(card) {
    if (active === card) return;
    if (active) { active.video.pause(); active.loop = false; statDay().swipes++; judgeVisit(active); }
    active = card;
    card.visitSec = 0;
    if (card.index >= cards.length - 3) extendFeed(4);
    if (card.meta.replay && !toldDone.has(card.meta.creator)) {
      toldDone.add(card.meta.creator);
      toast(`@${card.meta.creator} 的视频都看完了，现在开始重播`);
    }
    showWatched(card);          // badge reflects views before this one
    card.countedView = false;   // this visit counts once it is mostly watched
    await loadCard(card);
    const next = cards[card.index + 1];
    if (next) loadCard(next); // preload the next clip
    applyToggles(card);
    if (overLimit()) return showWall();
    if (active === card && $("#screen-feed").classList.contains("active")) {
      card.video.currentTime = 0;
      card.video.play().catch(() => $(".big-play", card.el).classList.remove("hidden"));
    }
  }

  function togglePlay(card) {
    if (card.video.paused) { if (overLimit()) return showWall(); card.video.play(); } else card.video.pause();
  }

  // ---------- subtitles ----------
  function segAt(clip, t) {
    const s = clip.segments;
    for (let i = s.length - 1; i >= 0; i--) if (t >= s[i].s - 0.05) return i;
    return 0;
  }

  function rubyHtml(seg, marks) {
    return seg.words.map((w, i) => w.py
      ? `<ruby data-wi="${i}" class="${w.h >= 4 ? "h" + Math.min(w.h, 7) : ""}${marks.has(i) ? " gm" : ""}">${esc(w.w)}<rt>${esc(w.py)}</rt></ruby>`
      : /^[\p{P}\p{S}\s]+$/u.test(w.w) ? `<span class="punct">${esc(w.w)}</span>` : `<span class="lat">${esc(w.w)}</span>`).join("");
  }

  function renderSub(card, i) {
    const segs = card.clip.segments;
    if (!segs.length) { $(".cur", card.el).textContent = "（这个视频没有识别到中文对白）"; return; }
    card.seg = i;
    const s = segs[i];
    $(".prev", card.el).textContent = segs[i - 1] ? segs[i - 1].zh : "";
    const g = grammarOf(s);
    $(".cur", card.el).innerHTML = rubyHtml(s, g.marks);
    $(".gram", card.el).innerHTML = g.hits.map(([n, en]) => `<span><b>${esc(n)}</b> ${esc(en)}</span>`).join("");
    $(".gram", card.el).classList.toggle("hidden", !g.hits.length);
    const n = [...s.zh].length;
    $(".cur", card.el).dataset.len = n > 50 ? "xxl" : n > 30 ? "xl" : n > 18 ? "l" : "";
    $(".cur", card.el).scrollTop = 0;
    card.el.classList.toggle("long-sub", n > 18);
    $(".en", card.el).textContent = s.en || "";
    $(".en", card.el).classList.toggle("mt", !!(card.clip.mt && s.en));
    $(".en", card.el).classList.remove("reveal");
    card.pausedAt = -1;
  }

  // change a control's big symbol and keep its small caption
  function setIcon(btn, text) { $(".ic", btn).textContent = text; }

  function applyToggles(card) {
    card.el.classList.toggle("no-py", !settings.py);
    card.el.classList.toggle("hide-en", !settings.en);
    card.video.playbackRate = settings.speed;
    card.video.defaultPlaybackRate = settings.speed;
    card.el.classList.toggle("hi-hsk", settings.hiHsk);
    card.el.classList.toggle("hi-gram", settings.hiGram);
  }

  // ---------- pause after each sentence, so you can say it yourself ----------
  function pauseForShadow(card, seg) {
    const v = card.video;
    card.pausedAt = card.seg;
    v.pause();
    const rec = $(".rec", card.el), bar = $(".rec-bar", card.el), label = $(".rec-label", card.el);
    rec.classList.remove("hidden");
    label.textContent = settings.autoResume ? "跟着说一遍…（点 ▶ 马上继续）" : "跟着说一遍，然后点 ▶ 继续";
    bar.style.transition = "none"; bar.style.width = "0%";
    clearTimeout(card.resumeTimer);
    const done = () => { rec.classList.add("hidden"); v.removeEventListener("play", done); clearTimeout(card.resumeTimer); };
    v.addEventListener("play", done);
    if (!settings.autoResume) return;
    // give the learner about as long as the sentence took, plus a second
    const ms = ((seg.e - seg.s) / settings.speed + 1) * 1000;
    requestAnimationFrame(() => { bar.style.transition = `width ${ms}ms linear`; bar.style.width = "100%"; });
    card.resumeTimer = setTimeout(() => {
      if (active === card && v.paused && card.pausedAt >= 0 && !overLimit()) v.play();
    }, ms);
  }

  // one animation loop drives subtitle sync, sentence looping and the daily timer
  let last = performance.now();
  function tick(now) {
    const dt = (now - last) / 1000; last = now;
    const c = active;
    const visible = document.visibilityState === "visible" && dt < 2;
    if (visible) statDay().open += dt;  // screen time: the app is open in front of you
    if (c && c.clip && !c.video.paused && visible) {
      usage.sec += dt;
      const sd = statDay(), who = c.meta.creator || "?";
      sd.watch += dt; sd.hours[new Date().getHours()] += dt;
      sd.creators[who] = (sd.creators[who] || 0) + dt;
      stats.clips[c.meta.id] = (stats.clips[c.meta.id] || 0) + dt;
      c.visitSec = (c.visitSec || 0) + dt;
      const segs = c.clip.segments;
      const t = c.video.currentTime;
      const d = c.video.duration || 0;
      if (d) {
        $(".progress-bar", c.el).style.width = (100 * t / d).toFixed(2) + "%";
        if (t / d > 0.6) markWatched(c);
      }
      const cur = segs[c.seg];
      if (c.loop && cur && t >= cur.e) c.video.currentTime = cur.s;
      else {
        const i = segAt(c.clip, t);
        // the next sentence often starts exactly where this one ends, so pause on either signal
        const ending = cur && (t >= cur.e - 0.05 || i > c.seg);
        if (settings.pauseEach && !c.shadowing && ending && c.pausedAt !== c.seg) pauseForShadow(c, cur);
        else if (i !== c.seg && segs.length) {
          if (i === c.seg + 1 && cur) heardSentence(cur); // played through a sentence without tapping its words
          renderSub(c, i);
        }
      }
      if (overLimit()) { c.video.pause(); showWall(); }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  function saveWords() { if (wordsDirty) { store.set("words", words); wordsDirty = false; } }
  setInterval(() => { store.set("usage", usage); saveWords(); saveStats(); }, 5000);
  window.addEventListener("pagehide", () => { saveWords(); saveStats(); });
  document.addEventListener("visibilitychange", () => { store.set("usage", usage); saveStats(); if (document.hidden && active) active.video.pause(); });

  // ---------- controls ----------
  const speeds = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
  function control(card, a, btn) {
    if (a === "nope") return openNope(card);
    if (!card.clip) return;
    const segs = card.clip.segments, v = card.video;
    if (a === "back2" || a === "fwd2") {
      v.currentTime = Math.max(0, Math.min((v.duration || 0) - 0.1, v.currentTime + (a === "fwd2" ? 2 : -2)));
      const i = segAt(card.clip, v.currentTime); if (segs.length) renderSub(card, i);
    } else if (a === "play") {
      togglePlay(card);
    } else if (a === "pause-each") {
      settings.pauseEach = !settings.pauseEach; store.set("settings", settings); cards.forEach(applyToggles);
      if (settings.pauseEach && card.loop) { card.loop = false; $('[data-a="loop"]', card.el)?.classList.remove("on"); }
      toast(settings.pauseEach ? "跟读模式：每句说完暂停" : "跟读模式：关");
    } else if (a === "prev" || a === "next") {
      const i = Math.max(0, Math.min(segs.length - 1, card.seg + (a === "next" ? 1 : -1)));
      if (!segs[i]) return;
      v.currentTime = segs[i].s; renderSub(card, i);
      if (v.paused) togglePlay(card);
    } else if (a === "loop") {
      card.loop = !card.loop; btn.classList.toggle("on", card.loop);
      toast(card.loop ? "单句循环：开" : "单句循环：关");
      if (card.loop && segs[card.seg]) { v.currentTime = segs[card.seg].s; if (v.paused) togglePlay(card); }
    } else if (a === "speed") {
      settings.speed = speeds[(speeds.indexOf(settings.speed) + 1) % speeds.length];
      store.set("settings", settings); cards.forEach(applyToggles);
      toast("速度 " + settings.speed.toFixed(1) + "x");
    } else if (a === "py") {
      settings.py = !settings.py; store.set("settings", settings); cards.forEach(applyToggles);
    } else if (a === "en") {
      settings.en = !settings.en; store.set("settings", settings); cards.forEach(applyToggles);
      toast(settings.en ? "显示英文" : "隐藏英文（点模糊处可以偷看）");
    } else if (a === "save") {
      const s = segs[card.seg]; if (!s) return;
      const k = saved.findIndex((x) => x.kind === "sentence" && x.zh === s.zh);
      if (k >= 0) { saved.splice(k, 1); toast("已取消收藏"); }
      else { saved.unshift({ kind: "sentence", zh: s.zh, py: s.py, en: s.en, clip: card.meta.id, s: s.s, e: s.e, box: 0, due: 0 }); feel(card.meta, 1); toast("已收藏这句"); }
      store.set("saved", saved); renderSub(card, card.seg); renderSheet();
    } else if (a === "shadow") shadow(card);
    else if (a === "more") openSheet(card);
    else if (a === "nope") openNope(card);
  }

  // ---------- "更多" bottom sheet: the less frequent switches ----------
  let sheetCard = null;
  function openSheet(card) {
    sheetCard = card;
    $("#sheet-title").textContent = `@${card.meta.creator}  ${card.meta.title}`;
    renderSheet();
    $("#sheet").classList.remove("hidden");
  }
  function renderSheet() {
    const card = sheetCard; if (!card) return;
    $("#sheet-speed").innerHTML = speeds.slice().reverse().map((x) =>
      `<button class="chip${x === settings.speed ? " on" : ""}" data-s="${x}">${x.toFixed(1)}x</button>`).join("");
    $("#sheet-sub").innerHTML = SUB_SIZES.map(([x, n]) =>
      `<button class="chip${x === settings.subSize ? " on" : ""}" data-z="${x}">${n}</button>`).join("");
    const s = card.clip && card.clip.segments[card.seg];
    const isSaved = !!s && saved.some((x) => x.kind === "sentence" && x.zh === s.zh);
    $('#sheet .tog[data-t="save"] .ic').textContent = isSaved ? "★" : "☆";
    $('#sheet .tog[data-t="save"] .lb').textContent = isSaved ? "已收藏" : "收藏这句";
    const on = { py: settings.py, en: settings.en, auto: settings.autoResume, each: settings.pauseEach, save: isSaved, hsk: settings.hiHsk, gram: settings.hiGram };
    document.querySelectorAll("#sheet .tog").forEach((b) => b.classList.toggle("on", !!on[b.dataset.t]));
    const n = views[card.meta.id] || (seen.has(card.meta.id) ? 1 : 0);
    $("#sheet-watched").textContent = n ? `这个视频你看过 ${n} 次` : "还没看完过这个视频";
    $("#sheet-unwatch").classList.toggle("hidden", !n);
  }
  $("#sheet").addEventListener("click", (e) => {
    if (e.target.id === "sheet") return $("#sheet").classList.add("hidden");  // tap outside closes
    const chip = e.target.closest(".chip"), tog = e.target.closest(".tog");
    if (chip && chip.dataset.z) { settings.subSize = +chip.dataset.z; applySubSize(); }
    else if (chip) settings.speed = +chip.dataset.s;
    else if (tog) {
      const t = tog.dataset.t;
      if (t === "nope") { $("#sheet").classList.add("hidden"); return openNope(sheetCard); }
      if (t === "save" || t === "each") { control(sheetCard, t === "save" ? "save" : "pause-each"); return renderSheet(); }
      const k = { py: "py", en: "en", auto: "autoResume", hsk: "hiHsk", gram: "hiGram" }[t];
      settings[k] = !settings[k];
    } else if (e.target.id === "sheet-unwatch" && sheetCard) {
      seen.delete(sheetCard.meta.id); delete views[sheetCard.meta.id];
      store.set("seen", [...seen]); store.set("views", views); showWatched(sheetCard);
    } else return;
    store.set("settings", settings); cards.forEach(applyToggles); renderSheet();
  });

  // ---------- "不想看": hide for 14 days, or delete (also from Drive) ----------
  let nopeCard = null;
  function openNope(card) {
    nopeCard = card;
    $("#nope-title").textContent = `@${card.meta.creator}  ${card.meta.title}`;
    $("#nope-del").classList.remove("hidden"); $("#nope-confirm").classList.add("hidden");
    $("#nope").classList.remove("hidden");
  }
  function dropCard(card) {
    const i = cards.indexOf(card);
    if (cards.length - i < 3) extendFeed(3);
    const next = cards[i + 1] || cards[i - 1];
    card.video.pause(); card.video.removeAttribute("src"); card.video.load();
    if (active === card) active = null;
    cards.splice(i, 1); cards.forEach((c, k) => { c.index = k; });
    card.el.remove();
    if (next) { next.el.scrollIntoView(); activate(next); }
    else showEmpty("没有更多视频了。");
  }
  $("#nope").addEventListener("click", async (e) => {
    const card = nopeCard, id = e.target.closest("button")?.id;
    if (e.target.id === "nope" || id === "nope-cancel") return $("#nope").classList.add("hidden");
    if (!card) return;
    if (id === "nope-hide") {
      hiddenUntil[card.meta.id] = Date.now() + HIDE_DAYS * 864e5; store.set("hidden", hiddenUntil);
      card.visitSec = 0; feel(card.meta, -2);
      $("#nope").classList.add("hidden"); dropCard(card); toast(`已隐藏 ${HIDE_DAYS} 天`);
    } else if (id === "nope-del") {
      $("#nope-del").classList.add("hidden"); $("#nope-confirm").classList.remove("hidden");
    } else if (id === "nope-confirm") {
      deleted.add(card.meta.id); store.set("deleted", [...deleted]);
      card.visitSec = 0; feel(card.meta, -3);
      $("#nope").classList.add("hidden"); dropCard(card);
      try {
        const where = await src.trash(card.meta.id);
        toast(where === "local" ? "已删除（这台手机上不再显示）" : "已删除（Drive 里移到了回收站）");
      }
      catch (err) { toast("这台手机上不再显示；Drive 删除失败：" + err.message); }
    }
  });

  // ---------- stats screen ----------
  const fmtMin = (sec) => sec >= 3600 ? (sec / 3600).toFixed(1) + " 小时" : Math.round(sec / 60) + " 分钟";
  function renderStats() {
    saveStats();
    const days = stats.days, d = statDay();
    const last7 = [...Array(7)].map((_, i) => { const t = new Date(Date.now() - (6 - i) * 864e5).toLocaleDateString("sv"); return [t, days[t]]; });
    const maxW = Math.max(60, ...last7.map(([, x]) => x ? x.watch : 0));
    const all = Object.values(days);
    const sum = (f) => all.reduce((a, x) => a + f(x), 0);
    const creators = {};
    all.forEach((x) => Object.entries(x.creators || {}).forEach(([k, v]) => { creators[k] = (creators[k] || 0) + v; }));
    const totalC = Object.values(creators).reduce((a, b) => a + b, 0) || 1;
    const topC = Object.entries(creators).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const hours = Array(24).fill(0); all.forEach((x) => (x.hours || []).forEach((v, h) => { hours[h] += v; }));
    const maxH = Math.max(1, ...hours);
    let streak = 0; for (let i = 0; ; i++) { const t = new Date(Date.now() - i * 864e5).toLocaleDateString("sv"); if ((days[t]?.watch || 0) >= 60) streak++; else if (i) break; else continue; }
    const titles = {}; cards.forEach((c) => { titles[c.meta.id] = c.meta; });
    // seen / total per creator: a finished one means it's time to add more of their videos
    const per = {};
    allClips.filter((c) => !deleted.has(c.id)).forEach((c) => { const p = per[c.creator] || (per[c.creator] = [0, 0]); p[1]++; if (seen.has(c.id)) p[0]++; });
    const progress = Object.entries(per).map(([k, [n, t]]) => [k, n, t]).sort((a, b) => b[1] / b[2] - a[1] / a[2]);
    const topClips = Object.entries(views).sort((a, b) => b[1] - a[1]).slice(0, 5);
    $("#stats-body").innerHTML = `
      <div class="st-grid">
        <div><b>${fmtMin(d.open)}</b><span>今天屏幕时间</span></div>
        <div><b>${fmtMin(d.watch)}</b><span>今天看视频</span></div>
        <div><b>${d.swipes}</b><span>今天刷了几次</span></div>
        <div><b>${d.done}</b><span>今天看完</span></div>
        <div><b>${streak} 天</b><span>连续学习</span></div>
        <div><b>${fmtMin(sum((x) => x.watch))}</b><span>一共看了</span></div>
      </div>
      <h3>最近 7 天</h3>
      <div class="st-bars">${last7.map(([t, x]) => `<div><i style="height:${Math.round(100 * (x ? x.watch : 0) / maxW)}%"></i>
        <small>${x ? Math.round(x.watch / 60) : 0}′</small><em>${t.slice(5)}</em><small>${x ? x.swipes : 0} 刷</small></div>`).join("")}</div>
      <h3>最喜欢的博主（按观看时间）</h3>
      ${topC.length ? topC.map(([k, v]) => `<div class="st-row"><span>@${esc(k)}</span><div class="st-meter"><i style="width:${(100 * v / totalC).toFixed(1)}%"></i></div><b>${Math.round(100 * v / totalC)}%</b></div>`).join("") : `<p class="note">还没有数据，先去刷几个视频。</p>`}
      <h3>每个博主看了多少</h3>
      ${progress.map(([k, n, t]) => `<div class="st-row"><span>@${esc(k)}</span><div class="st-meter"><i style="width:${(100 * n / t).toFixed(1)}%"></i></div><b>${n >= t ? "✓ 看完了" : n + "/" + t}</b></div>`).join("")}
      <h3>一天中什么时候看</h3>
      <div class="st-hours">${hours.map((v, h) => `<i title="${h}点 ${Math.round(v / 60)}分钟" style="height:${Math.max(2, Math.round(100 * v / maxH))}%"></i>`).join("")}</div>
      <div class="st-hlabels"><span>0点</span><span>6</span><span>12</span><span>18</span><span>23</span></div>
      <h3>看得最多的视频</h3>
      ${topClips.length ? topClips.map(([id, n]) => `<div class="st-row"><span>${esc(titles[id] ? "@" + titles[id].creator + " " + titles[id].title : id)}</span><b>×${n}</b></div>`).join("") : `<p class="note">还没有看完的视频。</p>`}
      <p class="note">隐藏中 ${Object.keys(hiddenUntil).length} 个 · 已删除 ${deleted.size} 个。数据只保存在这台手机上，点"导出"可以下载 JSON 以后分析。</p>
      <div id="st-users"></div><div id="st-drive"></div>`;
    // only you (the owner) see how many people use the app; nothing about who they are
    if (src.isOwner && src.isOwner()) {
      src.userStats().then((u) => {
        const el = $("#st-users");
        if (el && u && u.total != null) el.innerHTML = `<h3>用户（只有你能看到）</h3>
          <div class="st-grid"><div><b>${u.total}</b><span>总用户</span></div><div><b>${u.today}</b><span>今天打开</span></div>
          <div><b>${u.week}</b><span>最近 7 天</span></div><div><b>${u.newToday}</b><span>今天新用户</span></div></div>`;
      }).catch(() => {});
      if (src.storage) src.storage().then((q) => {
        const el = $("#st-drive");
        if (!el || !q || !q.limit) return;
        const pct = Math.round((q.used / q.limit) * 100), gb = (b) => (b / 1e9).toFixed(1);
        const each = (q.accounts || []).length > 1
          ? q.accounts.map((a) => `${esc(a.name)} ${gb(a.used)}/${gb(a.limit)}`).join(" · ") : "";
        el.innerHTML = `<p class="dim">Drive 空间：${gb(q.used)} / ${gb(q.limit)} GB（${pct}%）`
          + (pct >= 80 ? " ⚠ 快满了，可以加一个存储账号" : "") + (each ? "<br>" + each : "") + "</p>";
      }).catch(() => {});
    }
  }
  $("#stats-export").onclick = () => {
    saveStats();
    const data = { exported: new Date().toISOString(), stats, views, hidden: hiddenUntil, deleted: [...deleted], saved, settings };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
    a.download = `shua-stats-${today()}.json`; a.click();
  };

  // ---------- shadowing: hear the sentence, say it, hear yourself ----------
  async function shadow(card) {
    const s = card.clip.segments[card.seg];
    if (!s || card.shadowing) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast("这个浏览器不支持录音");
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { return toast("需要麦克风权限才能跟读"); }
    card.shadowing = true;
    const v = card.video, rec = $(".rec", card.el), bar = $(".rec-bar", card.el), label = $(".rec-label", card.el);
    const wasLoop = card.loop; card.loop = false;
    rec.classList.remove("hidden");
    try {
      label.textContent = "① 先听原句";
      v.currentTime = s.s; await v.play();
      await new Promise((r) => { const h = () => { if (v.currentTime >= s.e) { v.removeEventListener("timeupdate", h); r(); } }; v.addEventListener("timeupdate", h); });
      v.pause();
      label.textContent = "② 现在你说！";
      const chunks = [], mr = new MediaRecorder(stream);
      mr.ondataavailable = (e) => chunks.push(e.data);
      const ms = ((s.e - s.s) / v.playbackRate + 1.2) * 1000;
      mr.start();
      bar.style.transition = "none"; bar.style.width = "0%";
      requestAnimationFrame(() => { bar.style.transition = `width ${ms}ms linear`; bar.style.width = "100%"; });
      await new Promise((r) => setTimeout(r, ms));
      await new Promise((r) => { mr.onstop = r; mr.stop(); });
      label.textContent = "③ 听听你自己的";
      const audio = new Audio(URL.createObjectURL(new Blob(chunks, { type: mr.mimeType })));
      await audio.play();
      await new Promise((r) => { audio.onended = r; });
    } catch (e) { toast("跟读出错：" + e.message); }
    stream.getTracks().forEach((t) => t.stop());
    rec.classList.add("hidden"); bar.style.width = "0%";
    card.loop = wasLoop; card.shadowing = false;
  }

  // ---------- word popup ----------
  let popWord = null;
  function wordPopup(card, wi) {
    const s = card.clip.segments[card.seg], w = s.words[wi];
    card.video.pause();
    if (w.h) { markWord(w.w, { t: (words[w.w]?.t || 0) + 1, k: false }); saveWords(); badge(card); }
    popWord = { kind: "word", zh: w.w, py: w.py, en: w.g, ctx: s.zh, clip: card.meta.id, s: s.s, e: s.e, box: 0, due: 0 };
    $("#pop-w").textContent = w.w; $("#pop-py").textContent = w.py; $("#pop-g").textContent = w.g || "（词典里没有）";
    $("#pop-save").textContent = saved.some((x) => x.kind === "word" && x.zh === w.w) ? "已收藏" : "收藏这个词";
    $("#popup").classList.remove("hidden");
  }
  $("#pop-close").onclick = () => $("#popup").classList.add("hidden");
  $("#pop-save").onclick = () => {
    if (popWord && !saved.some((x) => x.kind === "word" && x.zh === popWord.zh)) { saved.unshift(popWord); store.set("saved", saved); toast("已收藏 " + popWord.zh);
      const m = cards.find((k) => k.meta.id === popWord.clip); if (m) feel(m.meta, 0.7); }
    $("#popup").classList.add("hidden");
  };

  // ---------- daily limit ----------
  const overLimit = () => usage.sec >= (settings.limit + usage.bonus) * 60;
  function showWall() {
    $("#wall-min").textContent = Math.round(usage.sec / 60);
    $("#limit-wall").classList.remove("hidden");
  }
  $("#wall-more").onclick = () => { usage.bonus += 5; store.set("usage", usage); $("#limit-wall").classList.add("hidden"); };
  $("#wall-review").onclick = () => { $("#limit-wall").classList.add("hidden"); showScreen("saved"); startReview(); };

  // ---------- saved list & review ----------
  function renderSaved() {
    $("#saved-count").textContent = saved.length ? `(${saved.length})` : "";
    $("#saved-list").innerHTML = saved.length ? saved.map((x, i) => `
      <li><div class="sv-zh">${esc(x.zh)} <span class="tag">${x.kind === "word" ? "词" : "句"}</span></div>
        <div class="sv-py">${esc(x.py)}</div><div class="sv-en">${esc(x.en)}</div>
        ${x.ctx ? `<div class="sv-ctx">${esc(x.ctx)}</div>` : ""}
        <button class="del" data-i="${i}" aria-label="删除">删除</button></li>`).join("")
      : `<li class="sv-empty">还没有收藏。看视频时点 ☆ 收藏句子，点词语可以收藏单词。</li>`;
  }
  $("#saved-list").addEventListener("click", (e) => {
    const b = e.target.closest(".del"); if (!b) return;
    saved.splice(+b.dataset.i, 1); store.set("saved", saved); renderSaved();
  });

  const DAYS = [0, 1, 2, 4, 8, 16, 32];
  let queue = [];
  function startReview() {
    queue = saved.filter((x) => (x.due || 0) <= Date.now());
    if (!queue.length) return toast(saved.length ? "今天没有要复习的了 👍" : "还没有收藏");
    $("#review").classList.remove("hidden"); showCard();
  }
  function showCard() {
    const x = queue[0];
    if (!x) { $("#review").classList.add("hidden"); toast("复习完成 🎉"); renderSaved(); return; }
    $("#rv-front").textContent = x.zh;
    $("#rv-back").innerHTML = `<div class="sv-py">${esc(x.py)}</div><div>${esc(x.en)}</div>` + (x.ctx ? `<div class="sv-ctx">${esc(x.ctx)}</div>` : "");
    $("#rv-back").classList.add("hidden");
    $("#rv-show").classList.remove("hidden"); $("#rv-again").classList.add("hidden"); $("#rv-good").classList.add("hidden");
    $("#rv-left").textContent = `还剩 ${queue.length}`;
  }
  $("#review-btn").onclick = startReview;
  $("#rv-show").onclick = () => {
    $("#rv-back").classList.remove("hidden");
    $("#rv-show").classList.add("hidden"); $("#rv-again").classList.remove("hidden"); $("#rv-good").classList.remove("hidden");
  };
  $("#rv-good").onclick = () => {
    const x = queue.shift(); x.box = Math.min((x.box || 0) + 1, DAYS.length - 1); x.due = Date.now() + DAYS[x.box] * 864e5;
    if (x.kind === "word" && x.box >= 2) { markWord(x.zh, { k: true }); saveWords(); } // remembered twice in a row
    store.set("saved", saved); showCard();
  };
  $("#rv-again").onclick = () => {
    const x = queue.shift(); x.box = 0; x.due = 0; queue.push(x);
    if (x.kind === "word") { markWord(x.zh, { k: false }); saveWords(); }
    store.set("saved", saved); showCard();
  };
  $("#rv-close").onclick = () => { $("#review").classList.add("hidden"); renderSaved(); };

  // ---------- settings ----------
  function renderSettings() {
    $("#set-limit").value = settings.limit;
    $("#set-en").checked = settings.en; $("#set-py").checked = settings.py; $("#set-auto").checked = settings.autoResume;
    $("#today-min").textContent = Math.round(usage.sec / 60);
    $("#hidden-count").textContent = Object.keys(hiddenUntil).length;
    $("#source-name").textContent = src.name;
    $("#set-level").value = settings.level ?? 0;
    $("#set-mix").value = settings.mix || "fit";
    $("#known-count").textContent = Object.values(words).filter((s) => s.k === true || (s.k === undefined && s.x >= KNOWN_AFTER)).length
      + " 个（另加 " + levelName(settings.level ?? 0) + " 以内的词）";
    const isDrive = !!src.signIn;
    $("#signin-btn").classList.toggle("hidden", !isDrive || !src.needsSignIn());
    $("#signout-btn").classList.toggle("hidden", !isDrive || src.needsSignIn());
    const email = src.account && !src.needsSignIn() ? src.account() : "";
    $("#acct").classList.toggle("hidden", !email);
    $("#acct-email").textContent = email + (src.isOwner && src.isOwner() ? "（管理员）" : "");
    $("#switch-btn").classList.toggle("hidden", !src.account || src.needsSignIn());
  }
  $("#unhide-btn").onclick = () => {
    for (const id in hiddenUntil) delete hiddenUntil[id];
    store.set("hidden", hiddenUntil); renderSettings(); toast("已恢复隐藏的视频"); restart();
  };
  $("#set-limit").onchange = (e) => { settings.limit = Math.max(5, +e.target.value || 30); store.set("settings", settings); };
  $("#set-en").onchange = (e) => { settings.en = e.target.checked; store.set("settings", settings); cards.forEach(applyToggles); };
  $("#set-mix").onchange = (e) => { settings.mix = e.target.value; store.set("settings", settings); restart(); };
  $("#set-auto").onchange = (e) => { settings.autoResume = e.target.checked; store.set("settings", settings); };
  $("#set-py").onchange =(e) => { settings.py = e.target.checked; store.set("settings", settings); cards.forEach(applyToggles); };
  $("#signin-btn").onclick = () => src.signIn().then(() => { renderSettings(); showScreen("feed"); start(); }).catch((e) => toast(e.message));
  // sign out and straight into Google's account chooser
  $("#switch-btn").onclick = () => {
    src.signOut(); feed.innerHTML = ""; cards.length = 0;
    src.signIn().then(() => { renderSettings(); showScreen("feed"); start(); toast("已切换账号"); })
      .catch((e) => { renderSettings(); showEmpty("已退出。", true); toast(e.message); });
  };
  $("#signout-btn").onclick = () => { src.signOut(); renderSettings(); feed.innerHTML = ""; showEmpty("已退出。", true); };

  // ---------- level picker ----------
  $("#set-level").innerHTML = LEVELS.map(([v, n]) => `<option value="${v}">${n}</option>`).join("");
  $("#set-level").onchange = (e) => { settings.level = +e.target.value; store.set("settings", settings); renderSettings(); restart(); };
  $("#level-buttons").innerHTML = LEVELS.map(([v, n]) => `<button class="pill ghost" data-l="${v}">${n}</button>`).join("");
  $("#level-buttons").addEventListener("click", (e) => {
    const b = e.target.closest("[data-l]"); if (!b) return;
    settings.level = +b.dataset.l; store.set("settings", settings);
    $("#level-pick").classList.add("hidden"); start();
  });
  // re-rank the feed (after a level change); keeps you on the first clip
  function restart() { if (active) active.video.pause(); active = null; start(); }

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js");
  if (settings.level === undefined) $("#level-pick").classList.remove("hidden");
  else start();
})();
