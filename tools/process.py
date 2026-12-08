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
    m = re.search(r"_(\d{15,})$", path.stem)
    vid = m.group(1) if m else re.sub(r"\W+", "_", path.stem)[-40:]
    title = path.stem
    title = re.sub(r"^\d{4}-\d{2}-\d{2}_", "", title)
    title = re.sub(r"_?\d{15,}$", "", title)
    title = title.split("#")[0].replace("_", " ").strip(" .…") or title
    date = path.stem[:10] if re.match(r"\d{4}-\d{2}-\d{2}", path.stem) else ""
    return vid, title, date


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
    import whisper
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
        for src in vids:
            vid, title, date = id_and_title(src)
            out_json = LIB / f"{vid}.json"
            if out_json.exists():
                print(f"skip {vid} (done)")
                continue
            print(f"== {vid} {title[:30]}")
            out_mp4 = LIB / f"{vid}.mp4"
            ffmpeg("-i", str(src), "-vf", "scale='if(gt(iw,ih),-2,720)':'if(gt(iw,ih),720,-2)'",
                   "-c:v", "libx264", "-preset", "medium", "-crf", "27", "-pix_fmt", "yuv420p",
                   "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(out_mp4))
            ffmpeg("-i", str(out_mp4), "-ss", "00:00:01", "-frames:v", "1", "-vf", "scale=360:-2",
                   "-q:v", "5", str(LIB / f"{vid}.jpg"))

            if model is None:
                print("   loading whisper", args.model)
                model = whisper.load_model(args.model)
            with tempfile.TemporaryDirectory() as td:
                wav = Path(td) / "a.wav"
                ffmpeg("-i", str(out_mp4), "-ac", "1", "-ar", "16000", str(wav))
                res = model.transcribe(str(wav), language="zh", fp16=False,
                                       initial_prompt="以下是普通话的句子，使用简体中文。")
            segs = []
            for s in res["segments"]:
                zh = s["text"].strip()
                if not HAN.search(zh):
                    continue
                words = words_for(zh, cedict, jieba, pinyin, Style)
                segs.append({"s": round(s["start"], 2), "e": round(s["end"], 2), "zh": zh,
                             "py": " ".join(w["py"] for w in words if "py" in w),
                             "en": "", "words": words})
            clip = annotate({"id": vid, "creator": creator, "title": title, "date": date,
                             "duration": probe_duration(out_mp4), "segments": segs})
            out_json.write_text(json.dumps(clip, ensure_ascii=False, indent=1), encoding="utf-8")
            print(f"   {len(segs)} sentences")
    build_catalog()


def build_catalog():
    items = []
    for j in sorted(LIB.glob("*.json")):
        if j.name == "catalog.json":
            continue
        c = json.loads(j.read_text(encoding="utf-8"))
        items.append({k: c[k] for k in ("id", "creator", "title", "date", "duration")} |
                     {"n": len(c["segments"]), "level": c.get("level", 0), "v": c.get("v", [])})
    items.sort(key=lambda x: x["date"], reverse=True)
    (LIB / "catalog.json").write_text(json.dumps({"version": 1, "clips": items}, ensure_ascii=False,
                                                 indent=1), encoding="utf-8")
    print(f"catalog: {len(items)} clips")


if __name__ == "__main__":
    sys.exit(main())
