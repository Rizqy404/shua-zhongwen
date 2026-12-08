#!/usr/bin/env python3
"""Apply sentence fixes and English translations to library/<id>.json.

translations file format (JSON):
  { "<clip id>": [ ["<fixed zh or null>", "<english>"], ... one per segment ] }
A null zh keeps the transcript. When zh changes, pinyin and word glosses are rebuilt.

Usage: python tools/apply_translations.py data/translations-batch1.json
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from process import LIB, build_catalog, load_cedict, words_for  # noqa: E402
from levels import annotate  # noqa: E402


def main(path):
    import jieba
    from pypinyin import pinyin, Style
    jieba.setLogLevel(60)
    cedict = load_cedict()
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    for cid, rows in data.items():
        f = LIB / f"{cid}.json"
        clip = json.loads(f.read_text(encoding="utf-8"))
        segs = clip["segments"]
        if len(rows) != len(segs):
            print(f"!! {cid}: {len(rows)} rows for {len(segs)} segments, skipped")
            continue
        for seg, (zh, en) in zip(segs, rows):
            if zh and zh != seg["zh"]:
                seg["zh"] = zh
                seg["words"] = words_for(zh, cedict, jieba, pinyin, Style)
                seg["py"] = " ".join(w["py"] for w in seg["words"] if "py" in w)
            seg["en"] = en
        annotate(clip)
        f.write_text(json.dumps(clip, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"ok {cid}")
    build_catalog()


if __name__ == "__main__":
    main(sys.argv[1])
