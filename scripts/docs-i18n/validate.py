"""Usage: python3 scripts/docs-i18n/validate.py scripts/docs-i18n/work/<lang>.json      (checked against work/en.json)
       python3 scripts/docs-i18n/validate.py scripts/docs-i18n/work/core-<lang>.json (checked against work/core-en.json)
Same keys and counts; code, URLs, links and tokens unchanged."""
import json, re, sys, os
here = os.path.dirname(os.path.abspath(__file__))
path = sys.argv[1]
en = json.load(open(os.path.join(here, "work", "core-en.json" if os.path.basename(path).startswith("core-") else "en.json")))
try:
    tr = json.load(open(path))
except Exception as e:
    print("INVALID JSON:", e); sys.exit(1)
errs = []
CODE = re.compile(r"`[^`]+`"); URL = re.compile(r"https?://[^\s)\]\"'<>`]+"); GUIDE = re.compile(r"\]\(guide:[a-z0-9-]+\)"); TOK = re.compile(r"\{\{[a-zA-Z]+\}\}")
def cmp(a, b, where):
    if isinstance(a, str):
        if not a.strip():
            if not isinstance(b, str) or b.strip(): errs.append(f"{where}: must stay empty like the English")
            return
        if not isinstance(b, str) or not b.strip(): errs.append(f"{where}: missing/empty"); return
        for rx, name in ((CODE, "inline code"), (URL, "URL"), (GUIDE, "guide link"), (TOK, "{{token}}")):
            if sorted(rx.findall(a)) != sorted(rx.findall(b)):
                errs.append(f"{where}: {name} differs. en={sorted(set(rx.findall(a)))[:4]} tr={sorted(set(rx.findall(b)))[:4]}")
        if a.count("**") != b.count("**"): errs.append(f"{where}: **bold** markers differ")
        # Text that is only code, URLs or product links (e.g. "[App Store](guide:app-store)") stays as is.
        prose = re.sub(r"\[[^\]]*\]\(guide:[a-z0-9-]+\)", "", CODE.sub("", URL.sub("", a)))
        if len(prose.strip(" ,.;:()")) > 40 and a.strip() == b.strip(): errs.append(f"{where}: left in English")
    elif isinstance(a, list):
        if not isinstance(b, list) or len(a) != len(b): errs.append(f"{where}: expected {len(a)} items, got {len(b) if isinstance(b, list) else type(b).__name__}"); return
        for i, (x, y) in enumerate(zip(a, b)): cmp(x, y, f"{where}[{i}]")
    elif isinstance(a, dict):
        if not isinstance(b, dict): errs.append(f"{where}: expected object"); return
        if set(a) != set(b): errs.append(f"{where}: keys differ, missing={sorted(set(a)-set(b))} extra={sorted(set(b)-set(a))}"); return
        for k in a: cmp(a[k], b[k], f"{where}.{k}")
cmp(en, tr, "root")
if errs:
    print(f"{len(errs)} problem(s):"); print("\n".join(errs[:60])); sys.exit(1)
print("OK")
