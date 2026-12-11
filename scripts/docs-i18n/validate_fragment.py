"""Merge a language's translated fragments into temp copies of its work files and validate them.
usage: python3 scripts/docs-i18n/validate_fragment.py <lang>"""
import json, subprocess, sys, os, tempfile
W = os.path.join(os.path.dirname(__file__), "work")
lang = sys.argv[1]

def apply(base, frag, en):
    out = json.loads(json.dumps(base))
    for art, a in frag.items():
        tgt = out.setdefault(art, {})
        for k, v in a.items():
            if k == "sections":
                tgt.setdefault("sections", {}).update(v)
            else:
                tgt[k] = v
    # drop articles/sections no longer in English
    for art in list(out):
        if art not in en: del out[art]; continue
        secs = out[art].get("sections")
        if isinstance(secs, dict):
            for sid in list(secs):
                if sid not in (en[art].get("sections") or {}): del secs[sid]
    return out

ok = True
for base_name, frag_name, en_name in ((f"core-{lang}.json", f"core-frag-{lang}.json", "core-en.json"), (f"{lang}.json", f"split-frag-{lang}.json", "en.json")):
    base = json.load(open(os.path.join(W, base_name)))
    frag = json.load(open(os.path.join(W, frag_name)))
    en = json.load(open(os.path.join(W, en_name)))
    merged = apply(base, frag, en)
    tmp = os.path.join(W, base_name.replace(".json", ".tmp.json"))
    json.dump(merged, open(tmp, "w"), ensure_ascii=False, indent=2)
    r = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "validate.py"), tmp], capture_output=True, text=True)
    print(base_name, (r.stdout + r.stderr).strip().splitlines()[-1] if (r.stdout + r.stderr).strip() else "no output")
    if "OK" not in r.stdout: ok = False; print(r.stdout[-2000:], r.stderr[-1000:])
    if len(sys.argv) > 2 and sys.argv[2] == "--write" and "OK" in r.stdout:
        os.replace(tmp, os.path.join(W, base_name))
    elif os.path.exists(tmp):
        os.remove(tmp)
sys.exit(0 if ok else 1)
