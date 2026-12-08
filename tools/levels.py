#!/usr/bin/env python3
"""HSK 3.0 levels for words and clips.

Word lists: data/hsk/1..7.json from github.com/drkameleon/complete-hsk-vocabulary
(MIT license; level 7 means the HSK 7-9 band). Words not in any list get 8 (beyond HSK).

annotate(clip) adds "h" (level) to every Chinese word, "level" to the clip (the level
that covers 90% of its words) and "v" (its unique words with levels) for the app's
recommendation feed.

Run directly to re-annotate every clip in library/ and rebuild catalog.json:
  python tools/levels.py
"""
import json
import re
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HSK_DIR = ROOT / "data" / "hsk"
HAN = re.compile(r"[一-鿿]")
BEYOND = 8


@lru_cache(maxsize=1)
def hsk_map():
    m = {}
    for lvl in range(1, 8):
        for e in json.loads((HSK_DIR / f"{lvl}.json").read_text(encoding="utf-8")):
            m.setdefault(e["s"], lvl)
    return m


def word_level(w):
    m = hsk_map()
    if w in m:
        return m[w]
    # jieba sometimes joins words (我刚, 送完); split greedily into the longest listed pieces
    i, worst = 0, 0
    while i < len(w):
        for j in range(len(w), i, -1):
            if w[i:j] in m:
                worst = max(worst, m[w[i:j]])
                i = j
                break
        else:
            worst = BEYOND if HAN.match(w[i]) else worst
            i += 1
    return worst or BEYOND


def annotate(clip):
    tokens = []
    for seg in clip["segments"]:
        for w in seg["words"]:
            if "py" in w:
                w["h"] = word_level(w["w"])
                tokens.append(w["h"])
    tokens.sort()
    clip["level"] = tokens[min(len(tokens) - 1, int(len(tokens) * 0.9))] if tokens else 0
    seen = {}
    for seg in clip["segments"]:
        for w in seg["words"]:
            if "h" in w:
                seen.setdefault(w["w"], w["h"])
    clip["v"] = [[w, h] for w, h in seen.items()]
    return clip


if __name__ == "__main__":
    from process import LIB, build_catalog
    for f in sorted(LIB.glob("*.json")):
        if f.name == "catalog.json":
            continue
        clip = annotate(json.loads(f.read_text(encoding="utf-8")))
        f.write_text(json.dumps(clip, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{clip['id']}  HSK {clip['level']}  {len(clip['v'])} words  {clip['title'][:20]}")
    build_catalog()
