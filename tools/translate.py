#!/usr/bin/env python3
"""Fill the empty sentence-level English ("en") in library/<id>.json with a local LLM
(Qwen2.5 Instruct converted to CTranslate2, CPU only, offline).

Each clip is translated in chunks of numbered lines, with the previous lines as context,
so dialogue reads naturally. Clips get "mt": true so the app can label the English
as machine-translated. Already-filled sentences are left alone.

Usage: python tools/translate.py [--model data/qwen1.5b-ct2] [--ids id1 id2 ...] [--redo]
"""
import argparse
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from process import LIB, build_catalog  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CHUNK = 12

SYSTEM = ("You translate Chinese subtitles of short drama videos into natural, accurate English "
          "for a Chinese learner. Translate every numbered line on its own, keep the numbering, "
          "one line out for each line in. Keep the meaning and tone of spoken Chinese; do not add "
          "explanations or speaker names. Output only the numbered English lines.")


class LLM:
    def __init__(self, model_dir):
        import ctranslate2
        from transformers import AutoTokenizer
        hub = {"qwen1.5b-ct2": "Qwen/Qwen2.5-1.5B-Instruct", "qwen3b-ct2": "Qwen/Qwen2.5-3B-Instruct"}
        self.tok = AutoTokenizer.from_pretrained(hub.get(Path(model_dir).name, model_dir))
        self.gen = ctranslate2.Generator(model_dir, device="cpu", compute_type="int8")

    def chat_batch(self, users, max_new=400, batch=8):
        """Greedy decoding, several prompts at once (much better CPU throughput than one by one)."""
        out = []
        for i in range(0, len(users), batch):
            toks = []
            for u in users[i:i + batch]:
                text = self.tok.apply_chat_template([{"role": "system", "content": SYSTEM},
                                                     {"role": "user", "content": u}],
                                                    tokenize=False, add_generation_prompt=True)
                toks.append(self.tok.convert_ids_to_tokens(self.tok.encode(text)))
            r = self.gen.generate_batch(toks, max_length=max_new, sampling_topk=1, max_batch_size=batch,
                                        repetition_penalty=1.05, include_prompt_in_result=False,
                                        end_token=["<|im_end|>", "<|endoftext|>"])
            out += [self.tok.decode(x.sequences_ids[0], skip_special_tokens=True) for x in r]
        return out


LINE = re.compile(r"^\s*(\d+)[.)、:：]\s*(?:[A-Z][a-z]+(?: [A-Z][a-z]+)?:\s+)?(.+?)\s*$")


def parse(reply, n):
    got = {}
    for ln in reply.splitlines():
        m = LINE.match(ln)
        if m and 1 <= int(m.group(1)) <= n:
            got.setdefault(int(m.group(1)), m.group(2))
    return got


def translate_lines(llm, lines, title):
    starts = list(range(0, len(lines), CHUNK))
    prompts = []
    for start in starts:  # context is the Chinese before each chunk, so chunks are independent
        part = lines[start:start + CHUNK]
        ctx = lines[max(0, start - 4):start]
        prompt = f"Video title: {title}\n"
        if ctx:
            prompt += "Previous lines (context only, do not translate):\n" + "\n".join(ctx) + "\n"
        prompt += "Translate these lines:\n" + "\n".join(f"{i + 1}. {z}" for i, z in enumerate(part))
        prompts.append(prompt)
    out = [""] * len(lines)
    missing = []
    for start, reply in zip(starts, llm.chat_batch(prompts)):
        part = lines[start:start + CHUNK]
        got = parse(reply, len(part))
        for i in range(len(part)):
            if i + 1 in got:
                out[start + i] = got[i + 1]
            else:
                missing.append(start + i)
    if missing:  # lines a chunk dropped: one line per prompt
        replies = llm.chat_batch([f"Video title: {title}\nTranslate these lines:\n1. {lines[k]}" for k in missing],
                                 max_new=120)
        for k, reply in zip(missing, replies):
            got = parse(reply, 1)
            out[k] = got.get(1) or (reply.strip().splitlines() or [""])[0]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=str(ROOT / "data" / "qwen1.5b-ct2"))
    ap.add_argument("--ids", nargs="*")
    ap.add_argument("--redo", action="store_true", help="also redo machine-translated clips")
    a = ap.parse_args()
    llm = LLM(a.model)
    files = [LIB / f"{i}.json" for i in a.ids] if a.ids else sorted(LIB.glob("*.json"))
    done = 0
    for f in files:
        if f.name == "catalog.json":
            continue
        clip = json.loads(f.read_text(encoding="utf-8"))
        segs = clip["segments"]
        todo = [s for s in segs if not s.get("en") or (a.redo and clip.get("mt"))]
        if not todo:
            continue
        t = time.time()
        ens = translate_lines(llm, [s["zh"] for s in todo], clip.get("title", ""))
        for s, en in zip(todo, ens):
            s["en"] = en
        clip["mt"] = True
        f.write_text(json.dumps(clip, ensure_ascii=False, indent=1), encoding="utf-8")
        done += 1
        print(f"{clip['id']}: {len(todo)} lines in {time.time() - t:.0f}s", flush=True)
    build_catalog()
    print(f"translated {done} clips")


if __name__ == "__main__":
    sys.exit(main())
