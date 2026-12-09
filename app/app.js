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
  const settings = Object.assign({ limit: 30, en: true, py: true, speed: 1, pauseEach: false, autoResume: true }, store.get("settings", {}));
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
    views[card.meta.id] = (views[card.meta.id] || 0) + 1; store.set("views", views);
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
  }

  // ---------- feed ----------
  const feed = $("#feed");
  const cards = [];
  let active = null;

  async function start() {
    if (src.needsSignIn()) return showEmpty("登录你的 Google 账号，读取 Drive 里的视频。", true);
    let cat;
    try { cat = await src.catalog(); } catch (e) { return showEmpty("读取视频目录失败：" + e.message, src.signIn); }
    $("#empty").classList.add("hidden");
    // unseen clips first; within each group the ones closest to your level, then newest
    const score = new Map(cat.clips.map((c) => [c.id, difficultyScore(coverage(c))]));
    const clips = cat.clips.slice().sort((a, b) => (seen.has(a.id) - seen.has(b.id)) ||
      (score.get(a.id) - score.get(b.id)) || (b.date > a.date ? 1 : -1));
    feed.innerHTML = "";
    cards.length = 0;
    clips.forEach((c, i) => cards.push(makeCard(c, i)));
    const io = new IntersectionObserver((ents) => ents.forEach((e) => { if (e.isIntersecting) activate(e.target._card); }), { root: feed, threshold: 0.6 });
    // covers only for cards near the screen, so hundreds of clips don't mean hundreds of Drive requests
    const near = new IntersectionObserver((ents) => ents.forEach((e) => {
      if (!e.isIntersecting) return;
      near.unobserve(e.target);
      const card = e.target._card;
      src.thumbUrl(card.meta.id).then((u) => { if (!card.video.poster) card.video.poster = u; }).catch(() => {});
    }), { root: feed, rootMargin: "200% 0px" });
    cards.forEach((c) => { io.observe(c.el); near.observe(c.el); });
  }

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
        <button data-a="save" title="收藏这句"><span class="ic">☆</span><small>收藏</small></button>
        <button data-a="loop" title="单句循环"><span class="ic">🔁</span><small>循环</small></button>
        <button data-a="pause-each" title="每句暂停跟读"><span class="ic">⏸</span><small>跟读</small></button>
        <button data-a="shadow" title="录音对比"><span class="ic">🎤</span><small>录音</small></button>
        <button data-a="speed" title="速度"><span class="ic">1.0x</span><small>速度</small></button>
        <button data-a="more" title="更多"><span class="ic">⋯</span><small>更多</small></button>
      </aside>
      <div class="panel">
        <div class="meta"><span class="lvl"></span><b>@${esc(meta.creator)}</b> ${esc(meta.title)}</div>
        <div class="subs">
          <div class="sub prev"></div>
          <div class="sub cur"></div>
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
    if (active) { active.video.pause(); active.loop = false; }
    active = card;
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

  function rubyHtml(seg) {
    return seg.words.map((w, i) => w.py
      ? `<ruby data-wi="${i}">${esc(w.w)}<rt>${esc(w.py)}</rt></ruby>`
      : `<span class="punct">${esc(w.w)}</span>`).join("");
  }

  function renderSub(card, i) {
    const segs = card.clip.segments;
    if (!segs.length) { $(".cur", card.el).textContent = "（这个视频没有识别到中文对白）"; return; }
    card.seg = i;
    const s = segs[i];
    $(".prev", card.el).textContent = segs[i - 1] ? segs[i - 1].zh : "";
    $(".cur", card.el).innerHTML = rubyHtml(s);
    $(".en", card.el).textContent = s.en || "";
    $(".en", card.el).classList.toggle("mt", !!(card.clip.mt && s.en));
    $(".en", card.el).classList.remove("reveal");
    setIcon($('[data-a="save"]', card.el), saved.some((x) => x.kind === "sentence" && x.zh === s.zh) ? "★" : "☆");
    card.pausedAt = -1;
  }

  // change a control's big symbol and keep its small caption
  function setIcon(btn, text) { $(".ic", btn).textContent = text; }

  function applyToggles(card) {
    card.el.classList.toggle("no-py", !settings.py);
    card.el.classList.toggle("hide-en", !settings.en);
    card.video.playbackRate = settings.speed;
    card.video.defaultPlaybackRate = settings.speed;
    setIcon($('[data-a="speed"]', card.el), settings.speed.toFixed(1) + "x");
    $('[data-a="speed"]', card.el).classList.toggle("on", settings.speed !== 1);
    $('[data-a="pause-each"]', card.el).classList.toggle("on", settings.pauseEach);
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
    if (c && c.clip && !c.video.paused && document.visibilityState === "visible") {
      usage.sec += dt;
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
  setInterval(() => { store.set("usage", usage); saveWords(); }, 5000);
  window.addEventListener("pagehide", saveWords);
  document.addEventListener("visibilitychange", () => { store.set("usage", usage); if (document.hidden && active) active.video.pause(); });

  // ---------- controls ----------
  const speeds = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
  function control(card, a, btn) {
    if (!card.clip) return;
    const segs = card.clip.segments, v = card.video;
    if (a === "back2" || a === "fwd2") {
      v.currentTime = Math.max(0, Math.min((v.duration || 0) - 0.1, v.currentTime + (a === "fwd2" ? 2 : -2)));
      const i = segAt(card.clip, v.currentTime); if (segs.length) renderSub(card, i);
    } else if (a === "play") {
      togglePlay(card);
    } else if (a === "pause-each") {
      settings.pauseEach = !settings.pauseEach; store.set("settings", settings); cards.forEach(applyToggles);
      if (settings.pauseEach && card.loop) { card.loop = false; $('[data-a="loop"]', card.el).classList.remove("on"); }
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
      else { saved.unshift({ kind: "sentence", zh: s.zh, py: s.py, en: s.en, clip: card.meta.id, s: s.s, e: s.e, box: 0, due: 0 }); toast("已收藏这句"); }
      store.set("saved", saved); renderSub(card, card.seg);
    } else if (a === "shadow") shadow(card);
    else if (a === "more") openSheet(card);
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
    const on = { py: settings.py, en: settings.en, auto: settings.autoResume };
    document.querySelectorAll("#sheet .tog").forEach((b) => b.classList.toggle("on", !!on[b.dataset.t]));
    const n = views[card.meta.id] || (seen.has(card.meta.id) ? 1 : 0);
    $("#sheet-watched").textContent = n ? `这个视频你看过 ${n} 次` : "还没看完过这个视频";
    $("#sheet-unwatch").classList.toggle("hidden", !n);
  }
  $("#sheet").addEventListener("click", (e) => {
    if (e.target.id === "sheet") return $("#sheet").classList.add("hidden");  // tap outside closes
    const chip = e.target.closest(".chip"), tog = e.target.closest(".tog");
    if (chip) settings.speed = +chip.dataset.s;
    else if (tog) {
      const k = { py: "py", en: "en", auto: "autoResume" }[tog.dataset.t];
      settings[k] = !settings[k];
    } else if (e.target.id === "sheet-unwatch" && sheetCard) {
      seen.delete(sheetCard.meta.id); delete views[sheetCard.meta.id];
      store.set("seen", [...seen]); store.set("views", views); showWatched(sheetCard);
    } else return;
    store.set("settings", settings); cards.forEach(applyToggles); renderSheet();
  });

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
    if (popWord && !saved.some((x) => x.kind === "word" && x.zh === popWord.zh)) { saved.unshift(popWord); store.set("saved", saved); toast("已收藏 " + popWord.zh); }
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
    $("#source-name").textContent = src.name;
    $("#set-level").value = settings.level ?? 0;
    $("#known-count").textContent = Object.values(words).filter((s) => s.k === true || (s.k === undefined && s.x >= KNOWN_AFTER)).length
      + " 个（另加 " + levelName(settings.level ?? 0) + " 以内的词）";
    const isDrive = !!src.signIn;
    $("#signin-btn").classList.toggle("hidden", !isDrive || !src.needsSignIn());
    $("#signout-btn").classList.toggle("hidden", !isDrive || src.needsSignIn());
  }
  $("#set-limit").onchange = (e) => { settings.limit = Math.max(5, +e.target.value || 30); store.set("settings", settings); };
  $("#set-en").onchange = (e) => { settings.en = e.target.checked; store.set("settings", settings); cards.forEach(applyToggles); };
  $("#set-auto").onchange = (e) => { settings.autoResume = e.target.checked; store.set("settings", settings); };
  $("#set-py").onchange =(e) => { settings.py = e.target.checked; store.set("settings", settings); cards.forEach(applyToggles); };
  $("#signin-btn").onclick = () => src.signIn().then(() => { renderSettings(); showScreen("feed"); start(); }).catch((e) => toast(e.message));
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
