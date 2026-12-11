#!/usr/bin/env python3
"""Turn downloaded short videos into study clips for the 刷中文 app.

For each .mp4 in the input folder(s):
  1. compress to 720p H.264 (+faststart) -> library/<id>.mp4
  2. transcribe the Mandarin speech with Whisper (local, CPU)
  3. split each sentence into words (jieba), add pinyin and a short
     English gloss per word from CC-CEDICT
  4. write library/<id>.json, then rebuild library/catalog.json

Sentence-level English ("en") is left empty here; fill it with
tools/apply_translations.py.

Usage:
  python tools/process.py <video folder> [<video folder> ...] [--max N] [--model small]
Already-processed ids are skipped.
"""
import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from levels import annotate  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
LIB = ROOT / "library"
CEDICT = ROOT / "data" / "cedict_ts.u8"


def load_cedict():
    d = {}
    line_re = re.compile(r"^(\S+) (\S+) \[([^\]]+)\] /(.+)/$")
    for line in CEDICT.read_text(encoding="utf-8").splitlines():
        if line.startswith("#"):
            continue
        m = line_re.match(line)
        if not m:
            continue
        simp, defs = m.group(2), m.group(4).split("/")
        defs = [x for x in defs if not x.startswith(("variant of", "old variant", "surname ", "CL:"))] or defs
        d.setdefault(simp, "; ".join(defs[:2]))
    return d


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True)


def probe_duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                          "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout
    return round(float(out.strip() or 0), 2)


def id_and_title(path: Path):
    """id, title, date, creator (None = use the folder name).
    Douyin files are named <date>_<desc>_<aweme_id>.mp4; yt-dlp files (Instagram, TikTok)
    are <id>.mp4 next to <id>.info.json."""
    info = path.with_suffix(".info.json")
    if info.exists():
        d = json.loads(info.read_text(encoding="utf-8"))
        text = (d.get("description") or d.get("title") or "").strip()
        title = re.split(r"\s#|^#", text)[0].strip() or text
        ud = d.get("upload_date") or ""
        date = f"{ud[:4]}-{ud[4:6]}-{ud[6:8]}" if len(ud) == 8 else ""
        title = title.splitlines()[0][:80] if title else ""
        return d["id"], to_simp(title), date, to_simp(d.get("uploader") or d.get("channel") or "")
    m = re.search(r"_(\d{15,})$", path.stem)
    vid = m.group(1) if m else re.sub(r"\W+", "_", path.stem)[-40:]
    title = path.stem
    title = re.sub(r"^\d{4}-\d{2}-\d{2}_", "", title)
    title = re.sub(r"_?\d{15,}$", "", title)
    title = title.split("#")[0].replace("_", " ").strip(" .…") or title
    date = path.stem[:10] if re.match(r"\d{4}-\d{2}-\d{2}", path.stem) else ""
    return vid, title, date, None


def to_simp(text):
    from zhconv import convert
    return convert(text, "zh-cn")


HAN = re.compile(r"[一-鿿]")


def words_for(text, cedict, jieba, pinyin, Style):
    out = []
    for w in jieba.cut(text):
        if not w.strip():
            continue
        if not HAN.search(w):
            out.append({"w": w})
            continue
        py = " ".join(x[0] for x in pinyin(w, style=Style.TONE))
        gloss = cedict.get(w)
        if gloss is None and len(w) > 1:  # fall back to per-character glosses
            gloss = " · ".join(f"{c}: {cedict.get(c, '?').split(';')[0]}" for c in w)
        out.append({"w": w, "py": py, "g": gloss or ""})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("folders", nargs="+")
    ap.add_argument("--max", type=int, default=0, help="per folder, newest first; 0 = all")
    ap.add_argument("--model", default="small")
    args = ap.parse_args()

    import jieba
    from pypinyin import pinyin, Style
    jieba.setLogLevel(60)

    LIB.mkdir(exist_ok=True)
    cedict = load_cedict()
    model = None

    for folder in map(Path, args.folders):
        creator = folder.name
        vids = sorted(folder.glob("*.mp4"), reverse=True)
        if args.max:
            vids = vids[: args.max]
        for n, src in enumerate(vids, 1):
            try:
                model = process_one(src, creator, cedict, jieba, pinyin, Style, model, args.model)
            except Exception as e:  # keep going; one bad file must not stop an overnight run
                print(f"   FAILED {src.name}: {e}", flush=True)
            if n % 10 == 0:
                build_catalog()
    build_catalog()


def process_one(src, creator, cedict, jieba, pinyin, Style, model, model_name):
    vid, title, date, who = id_and_title(src)
    out_json = LIB / f"{vid}.json"
    if out_json.exists() or vid in skipped():
        return model
    print(f"== {vid} {title[:30]}", flush=True)
    out_mp4 = LIB / f"{vid}.mp4"
    tmp_mp4 = LIB / f"{vid}.part.mp4"
    if model is None:
        print("   loading whisper", model_name, flush=True)
        model = load_model(model_name)
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "a.wav"
        ffmpeg("-i", str(src), "-ac", "1", "-ar", "16000", str(wav))  # transcribe first: skipped clips are never re-encoded
        res = transcribe(model, wav)
    segs = []
    for s in res["segments"]:
        zh = to_simp(s["text"].strip())
        if not HAN.search(zh):
            continue
        words = words_for(zh, cedict, jieba, pinyin, Style)
        segs.append({"s": round(s["start"], 2), "e": round(s["end"], 2), "zh": zh,
                     "py": " ".join(w["py"] for w in words if "py" in w),
                     "en": "", "words": words})
    if len(segs) < 3:  # music-only or near-silent: nothing to study
        with open(LIB / "_skipped.txt", "a", encoding="utf-8") as f:
            f.write("\t".join([vid, f"{len(segs)} sentences", str(src)]) + "\n")
        print(f"   skipped: only {len(segs)} sentences", flush=True)
        return model
    ffmpeg("-i", str(src), "-vf", "scale='if(gt(iw,ih),-2,720)':'if(gt(iw,ih),720,-2)'",
           "-c:v", "libx264", "-preset", "medium", "-crf", "27", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(tmp_mp4))
    tmp_mp4.replace(out_mp4)
    ffmpeg("-i", str(out_mp4), "-ss", "00:00:01", "-frames:v", "1", "-vf", "scale=360:-2",
           "-q:v", "5", str(LIB / f"{vid}.jpg"))
    clip = annotate({"id": vid, "creator": who or creator, "title": title, "date": date,
                     "duration": probe_duration(out_mp4), "segments": segs})
    out_json.write_text(json.dumps(clip, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"   {len(segs)} sentences, {clip.get('level')}", flush=True)
    return model


PROMPT = "以下是普通话的句子，使用简体中文。"


def load_model(name):
    """faster-whisper (CTranslate2, int8) when installed: same Whisper model, ~2-3x faster on CPU.
    Falls back to openai-whisper."""
    try:
        import types
        sys.modules.setdefault("av", types.ModuleType("av"))  # only its decode_audio needs PyAV; we pass arrays
        from faster_whisper import WhisperModel
        return WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=12)
    except ImportError:
        import whisper
        return whisper.load_model(name)


def transcribe(model, wav):
    if hasattr(model, "supported_languages"):  # faster-whisper
        import numpy as np
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(wav), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                             capture_output=True, check=True).stdout
        audio = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
        segs, _ = model.transcribe(audio, language="zh", initial_prompt=PROMPT, vad_filter=False)
        return {"segments": [{"text": x.text, "start": x.start, "end": x.end} for x in segs]}
    return model.transcribe(str(wav), language="zh", fp16=False, initial_prompt=PROMPT)


def skipped():
    f = LIB / "_skipped.txt"
    return {ln.split("\t")[0] for ln in f.read_text(encoding="utf-8").splitlines()} if f.exists() else set()


def build_catalog():
    items = []
    for j in sorted(LIB.glob("*.json")):
        if j.name == "catalog.json":
            continue
        c = json.loads(j.read_text(encoding="utf-8"))
        items.append({k: c[k] for k in ("id", "creator", "title", "date", "duration")} |
                     {"n": len(c["segments"]), "level": c.get("level", 0), "v": c.get("v", [])})
    items.sort(key=lambda x: x["date"], reverse=True)
    # compact: the app downloads this on every start. v is grouped by level:
    # v[i] = the clip's words at HSK level i+1, space separated (level 8 = beyond HSK)
    for it in items:
        groups = [[] for _ in range(8)]
        for w, h in it["v"]:
            groups[min(max(int(h or 8), 1), 8) - 1].append(w)
        it["v"] = [" ".join(g) for g in groups]
    (LIB / "catalog.json").write_text(json.dumps({"version": 2, "clips": items}, ensure_ascii=False,
                                                 separators=(",", ":")), encoding="utf-8")
    print(f"catalog: {len(items)} clips")


if __name__ == "__main__":
    sys.exit(main())
