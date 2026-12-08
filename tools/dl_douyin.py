"""Run the douyin skill's pw-download.py with downloads going to raw/dy (C: is nearly full).
Usage: python tools/dl_douyin.py <profile URL> [--max N]   (run with the skill's .venv python)"""
import importlib.util, sys
from pathlib import Path

SKILL = Path.home() / ".claude/skills/douyin-batch-download/scripts"
ROOT = Path(__file__).resolve().parent.parent / "raw" / "dy"
sys.path.insert(0, str(SKILL))
spec = importlib.util.spec_from_file_location("pwdl", SKILL / "pw-download.py")
pwdl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pwdl)
pwdl.get_download_path = lambda: ROOT
sys.argv = [sys.argv[0], *sys.argv[1:], "--headless"]
pwdl.main()
