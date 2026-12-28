"""Shared helpers for the self-training scripts (standard library only)."""
import json, os, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCES = ("owner", "local-model", "supplier")


def read_config(path):
    """Return settings from a 'name = value' file. Unreadable file -> safe defaults."""
    cfg = {"use_owner": "true", "use_local_model": "true", "use_supplier": "false",
           "weight_owner_correction": "3", "weight_owner": "2", "weight_local_model": "1",
           "ask_local_advice_only": "true"}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                name, value = line.split("=", 1)
                cfg[name.strip()] = value.strip()
    except OSError:
        cfg["use_supplier"] = "false"
    return cfg


def flag(cfg, name):
    return str(cfg.get(name, "false")).lower() == "true"


def terms_checked():
    """True only if docs/TERMS-CHECKED.md has an entry with clause, URL and a dated line."""
    try:
        text = open(os.path.join(ROOT, "docs", "TERMS-CHECKED.md"), encoding="utf-8").read()
    except OSError:
        return False
    return all(re.search(p, text, re.M) for p in
               (r"^Clause:\s*\S", r"^URL:\s*\S", r"^Date:\s*\d{4}-\d{2}-\d{2}"))


def supplier_allowed(cfg):
    """Supplier records are allowed only if the switch is true AND terms were recorded."""
    return flag(cfg, "use_supplier") and terms_checked()


def effective_source(rec):
    """Tag of a record. Unknown or missing -> supplier. Context with supplier text -> supplier."""
    src = rec.get("source")
    if src not in SOURCES:
        return "supplier"
    ctx = rec.get("context_sources") or []
    if src == "local-model" and any(c not in ("owner", "local-model") for c in ctx):
        return "supplier"
    return src


def load_records(path):
    """Yield (record, approved_by_sidecar) from a .jsonl file or a folder of .json files."""
    if os.path.isdir(path):
        for name in sorted(os.listdir(path)):
            if name.endswith(".json"):
                full = os.path.join(path, name)
                with open(full, encoding="utf-8") as f:
                    rec = json.load(f)
                yield rec, os.path.exists(full[:-5] + ".approved") or os.path.exists(full + ".approved")
        return
    ids = set()
    try:
        with open(path + ".approved.ids", encoding="utf-8") as f:
            ids = {l.strip() for l in f if l.strip()}
    except OSError:
        pass
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                rec = json.loads(line)
                yield rec, rec.get("id") in ids


def is_approved(rec, sidecar):
    return rec.get("approved") is True or sidecar


def weight_of(rec, src, cfg):
    if src == "owner":
        name = "weight_owner_correction" if rec.get("kind") == "correction" else "weight_owner"
    else:
        name = "weight_local_model"
    return int(cfg.get(name, 1))
