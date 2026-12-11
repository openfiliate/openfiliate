"""Recreates work/core-<lang>.json and work/<lang>.json from the generated bodies (work/ is not committed).
Run after export-en.mts (it needs work/core-en.json and work/en.json); existing work files are left alone unless --force.
Sections the English no longer has are dropped; new English sections are left for you to translate (validate.py lists them)."""
import json, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
work = os.path.join(here, "work")
bodies = os.path.join(here, "..", "..", "packages", "core", "src", "docs-locales", "bodies")
force = "--force" in sys.argv[1:]
sets = {name: json.load(open(os.path.join(work, f"{name}en.json"))) for name in ("core-", "")}
for loc in ["de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"]:
    text = open(os.path.join(bodies, f"{loc}.ts")).read()
    generated = json.loads(re.search(r"DocsBodies = (\{.*\});\nexport default", text, re.S).group(1))
    for prefix, en in sets.items():
        path = os.path.join(work, f"{prefix}{loc}.json")
        if os.path.exists(path) and not force: print(path, "exists, kept"); continue
        out = {}
        for art, en_g in en.items():
            g = generated.get(art)
            if not g: continue
            o = {k: g[k] for k in en_g if k != "sections" and k in g}
            o["sections"] = {sid: g["sections"][sid] for sid in en_g["sections"] if sid in (g.get("sections") or {})}
            out[art] = o
        json.dump(out, open(path, "w"), ensure_ascii=False, indent=2)
        print(path, "written")
