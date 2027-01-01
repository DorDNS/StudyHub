#!/usr/bin/env python3
"""Compilation et publication des fiches, lancées par GitHub Actions.

compile : compile les fiches modifiées. Tourne SANS aucun secret, car il traite les sources.
publish : copie les PDF dans le site et note le résultat. Ne compile et n'exécute rien des sources.

Ce script vit dans le dépôt du site : le jeton de l'éditeur ne peut pas le modifier.
"""
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

SOURCES = Path(os.environ.get("SOURCES_DIR", ".")).resolve()
SITE = Path(os.environ.get("SITE_DIR", "site")).resolve()
OUT = Path(os.environ.get("OUT_DIR", "out")).resolve()
FORCE = os.environ.get("FORCE") == "true"
ID = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
CATEGORIES = {"math", "cs", "phy", "gf"}
UE_ORDER = ["math", "phy", "cs", "gf"]  # maths, physique, informatique, formation générale
ENGINES = {"pdflatex": "-pdf", "xelatex": "-pdfxe", "lualatex": "-pdflua"}
MAX_PDF = 50 * 1024 * 1024
MAX_FILE = 10 * 1024 * 1024
ASSET = re.compile(r"[\w.-]+\.(png|jpe?g|gif|webp|svg)", re.I)
TOOLS = Path(__file__).resolve().parent
WEB = re.compile(r"https://[^\s\"'<>]{3,500}")


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], check=True,
                          capture_output=True, text=True).stdout


def inputs(doc_id):
    """{chemin: sha} des fichiers qui comptent (même règle que l'éditeur)."""
    prefix = f"docs/{doc_id}/"
    files = {}
    for line in git(SOURCES, "ls-tree", "-r", "-z", "HEAD", "--", prefix).split("\0"):
        if line:
            meta, path = line.split("\t", 1)
            name = path[len(prefix):]
            if name != "build.json" and not name.startswith("backups/"):
                files[name] = meta.split()[2]
    return files


def command(meta, work):
    fmt = meta.get("format")
    if fmt == "typst":
        return ["typst", "compile", "--root", ".", "main.typ", "main.pdf"]
    if fmt == "latex":
        # Shell escape restreint (défaut de TeX Live) : nécessaire à minted, limité à une liste blanche
        latexmk = ["latexmk", "-norc", ENGINES[meta.get("engine", "pdflatex")],
                   "-interaction=nonstopmode", "-halt-on-error", "main.tex"]
        image = os.environ.get("LATEX_IMAGE")
        if not image:
            return latexmk
        return ["docker", "run", "--rm", "--network", "none",
                "--user", f"{os.getuid()}:{os.getgid()}", "-e", "HOME=/tmp",
                "-v", f"{work}:/work", "-w", "/work", image, *latexmk]
    raise ValueError(f"Format inconnu : {fmt}")


def ignore(folder, names):
    return [n for n in names if n in ("backups", "build.json") or os.path.islink(os.path.join(folder, n))]


def compile_doc(folder, out):
    """Retourne (réussite, journal, fiche, format). Le Markdown devient une page web, le reste un PDF."""
    doc_id = folder.name
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / "doc"
        shutil.copytree(folder, work, ignore=ignore)
        fmt = None
        try:
            meta = json.loads((work / "doc.json").read_text(encoding="utf-8"))
            fmt = meta.get("format")
            fiche = meta.get("fiche") if isinstance(meta.get("fiche"), dict) else {}
            if isinstance(meta.get("button"), str):
                fiche = {**fiche, "button": meta["button"]}
            if fmt == "link":  # cours en ligne : rien à compiler
                url = meta.get("url")
                if not (isinstance(url, str) and WEB.fullmatch(url)):
                    return False, "Adresse invalide (https:// attendu).", fiche, fmt
                return True, "", {**fiche, "url": url}, fmt
            if fmt == "markdown":
                result_file = Path(tmp) / "note.json"
                assets = Path(tmp) / "assets"
                run = ["node", str(TOOLS / "md-render.mjs"), str(work), str(result_file), str(assets), doc_id]
            else:
                result_file = work / "main.pdf"
                result_file.unlink(missing_ok=True)
                run = command(meta, work)
            result = subprocess.run(run, cwd=work, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, timeout=900)
            log = result.stdout.decode("utf-8", "replace")
            ok = result.returncode == 0 and result_file.is_file()
        except (OSError, ValueError, KeyError, AttributeError, subprocess.TimeoutExpired) as error:
            return False, str(error), {}, fmt
        if ok and fmt == "markdown":
            shutil.copy(result_file, out / f"{doc_id}.note.json")
            if assets.is_dir():
                shutil.copytree(assets, out / f"{doc_id}.files", dirs_exist_ok=True)
        elif ok:
            shutil.copy(result_file, out / f"{doc_id}.pdf")
        return ok, "" if ok else log[-6000:], fiche, fmt


def documents():
    for meta in sorted((SOURCES / "docs").glob("*/doc.json")):
        folder = meta.parent
        if ID.fullmatch(folder.name) and not folder.is_symlink() and not meta.is_symlink():
            yield folder.name, folder


def is_draft(folder):
    """Un brouillon reste dans le dépôt privé tant que l'éditeur ne l'a pas publié."""
    try:
        return json.loads((folder / "doc.json").read_text(encoding="utf-8")).get("draft") is True
    except (OSError, ValueError, AttributeError):
        return False


def compile_all():
    OUT.mkdir(parents=True, exist_ok=True)
    results = {}
    for doc_id, folder in documents():
        if is_draft(folder):
            continue
        files = inputs(doc_id)
        status = folder / "build.json"
        if not FORCE and status.is_file() and not status.is_symlink():
            try:
                if json.loads(status.read_text(encoding="utf-8"))["files"] == files:
                    continue
            except (ValueError, KeyError, TypeError):
                pass
        print(f"Compilation de {doc_id}", flush=True)
        ok, log, fiche, fmt = compile_doc(folder, OUT)
        if not ok:
            print(log)
        results[doc_id] = {
            "ok": ok, "files": files, "log": log, "fiche": fiche, "format": fmt,
            "date": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
    (OUT / "results.json").write_text(json.dumps(results), encoding="utf-8")


def valid_pdf(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_PDF:
        return False
    with path.open("rb") as handle:
        return handle.read(5) == b"%PDF-"


def text(value, fallback):
    return value.strip()[:200] if isinstance(value, str) and value.strip() else fallback


def link_to(entry, doc_id, note):
    """Fait pointer une entrée du catalogue vers la page web ou le PDF."""
    old = entry.get("url", "")
    if old and not old.startswith("note.html"):
        entry["previousUrl"] = old  # l'ancien lien externe reste noté
    entry.pop("url", None)
    entry.pop("pdf", None)
    if note:
        entry["url"] = f"note.html?id={doc_id}"
    else:
        entry["pdf"] = f"pdf/{doc_id}.pdf"


KINDS = {"methods": "Fiche Méthodes", "handout": "Polycopié", "formulas": "Formulaire",
         "revision": "Fiche de Révisions", "recap": "Récap", "notes": "Notes", "online": "Cours en ligne"}


def point(entry, doc_id, fiche, note):
    """Adresse et nom du bouton d'une entrée."""
    url = fiche.get("url")
    if isinstance(url, str) and WEB.fullmatch(url):
        entry.pop("pdf", None)
        entry["url"], entry["kind"] = url, "online"
    else:
        link_to(entry, doc_id, note)
    if "button" in fiche:  # nom vide : retour au nom par défaut
        name = text(fiche["button"], "")[:60]
        if name:
            entry["button"] = name
        else:
            entry.pop("button", None)


def module_key(module):
    """Ordre par défaut (même règle que editor/src/order.js) : UE, puis code module, puis nom."""
    code = module.get("code") or (module["id"].upper() if re.fullmatch(r"(sm|sp|te|ti|fe|st)\d\w*", module["id"]) else "")
    def natural(text):  # ST2 avant ST10, sans tenir compte des accents ni des majuscules
        plain = unicodedata.normalize("NFD", text).encode("ascii", "ignore").decode().lower()
        return [int(p) if p.isdigit() else p for p in re.split(r"(\d+)", plain)]

    category = module.get("category")
    return (UE_ORDER.index(category) if category in UE_ORDER else len(UE_ORDER),
            not code, natural(code), natural(str(module.get("title", ""))))


def manual_order():
    """docs/order.json, écrit par l'éditeur :
    {"S7": [modules rangés à la main], "documents": {"module": [documents]}, "hidden": [documents masqués]}."""
    path = SOURCES / "docs" / "order.json"
    if not small_file(path):
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    def ids(value):
        return [i for i in value if isinstance(i, str)] if isinstance(value, list) else []

    documents = data.get("documents") if isinstance(data.get("documents"), dict) else {}
    return {**{k: ids(v) for k, v in data.items() if k != "documents"},
            "documents": {k: ids(v) for k, v in documents.items()}}


def arrange_documents(module, manual):
    """Range les documents d'un module et marque ceux qui sont masqués."""
    chosen = manual.get("documents", {}).get(module["id"], [])
    if "items" in module:  # tri stable : un document absent de la liste reste à la suite
        module["items"].sort(key=lambda e: chosen.index(e.get("id")) if e.get("id") in chosen else len(chosen))
        module.pop("hidden", None)
    for entry in module.get("items", [module]):
        if entry.get("id") in manual.get("hidden", []):
            entry["hidden"] = True
        else:
            entry.pop("hidden", None)


def sort_catalog(catalog, manual):
    semesters = {}
    for module in catalog["fiches"]:
        semesters.setdefault(module.get("semester", ""), []).append(module)
    result = []
    for semester in sorted(semesters, key=lambda s: int(re.sub(r"\D", "", s) or 0)):
        modules = sorted(semesters[semester], key=module_key)
        known = {m["id"]: m for m in modules}
        listed = [known[i] for i in dict.fromkeys(manual.get(semester, [])) if i in known]
        if listed:  # un module absent de la liste se glisse devant le premier qui le suit par défaut
            for module in [m for m in modules if m not in listed]:
                index = next((n for n, other in enumerate(listed) if module_key(other) > module_key(module)), len(listed))
                listed.insert(index, module)
            modules = listed
        result += modules
    for module in result:
        arrange_documents(module, manual)
    catalog["fiches"] = result


def add_to_catalog(catalog, doc_id, fiche, note=False):
    fiches = catalog["fiches"]
    for top in fiches:
        for entry in [top, *top.get("items", [])]:
            if entry.get("id") == doc_id and "items" not in entry:
                point(entry, doc_id, fiche, note)
                return
    kind = fiche.get("kind") if fiche.get("kind") in KINDS else None
    entry = {"id": doc_id, **({"kind": kind} if kind else {})}
    point(entry, doc_id, fiche, note)
    item = {"badge": "Fiche", "title": text(fiche.get("label"), "") or KINDS.get(kind) or text(fiche.get("title"), doc_id), **entry}
    parent = fiche.get("parent")
    if not (isinstance(parent, str) and ID.fullmatch(parent)):
        parent = None
    group = next((f for f in fiches if f.get("id") == (parent or doc_id)), None)
    if group:
        if "items" not in group:  # le module n'avait qu'un document : il devient un groupe
            first = {key: group.pop(key) for key in ("pdf", "url", "previousUrl", "kind", "button") if key in group}
            group["items"] = [{"badge": "Fiche", "id": group["id"], "title": KINDS.get(first.get("kind"), "Fiche"), **first}]
            group.setdefault("pageTitle", group["title"])
        group["items"].append(item)
        return
    semester = text(fiche.get("semester"), "S9")
    category = text(fiche.get("category"), "cs")
    code = text(fiche.get("code"), "")[:16]
    module = {"id": parent or doc_id, "title": text(fiche.get("title"), doc_id),
              **({"code": code} if code else {}),
              "semester": semester if re.fullmatch(r"S\d{1,2}", semester) else "S9",
              "category": category if category in CATEGORIES else "cs"}
    # le second document d'un module peut être publié avant le premier
    fiches.append({**module, "items": [item]} if parent else {**module, **entry})


def small_file(path):
    return not path.is_symlink() and path.is_file() and path.stat().st_size <= MAX_FILE


def valid_output(doc_id, result):
    if result.get("format") == "link":
        return bool(WEB.fullmatch(str(result["fiche"].get("url", ""))))
    if result.get("format") != "markdown":
        return valid_pdf(OUT / f"{doc_id}.pdf")
    note = OUT / f"{doc_id}.note.json"
    if not small_file(note):
        return False
    try:
        return isinstance(json.loads(note.read_text(encoding="utf-8")).get("html"), str)
    except (ValueError, AttributeError):
        return False


def copy_output(doc_id, note):
    """Copie le résultat dans le site ; retire l'autre forme de la même fiche."""
    assets = SITE / "notes" / doc_id
    shutil.rmtree(assets, ignore_errors=True)
    if not note:
        (SITE / "notes" / f"{doc_id}.json").unlink(missing_ok=True)
        shutil.copyfile(OUT / f"{doc_id}.pdf", SITE / "pdf" / f"{doc_id}.pdf")
        return
    shutil.copyfile(OUT / f"{doc_id}.note.json", SITE / "notes" / f"{doc_id}.json")
    source = OUT / f"{doc_id}.files"
    if source.is_dir() and not source.is_symlink():
        for file in source.iterdir():
            if ASSET.fullmatch(file.name) and small_file(file):
                assets.mkdir(exist_ok=True)
                shutil.copyfile(file, assets / file.name)


def publish_site(results):
    """Repart de la version distante à chaque essai, pour ne rien écraser."""
    for attempt in range(3):
        git(SITE, "fetch", "origin", "main")
        git(SITE, "reset", "--hard", "origin/main")
        path = SITE / "data" / "catalog.json"
        catalog = json.loads(path.read_text(encoding="utf-8"))
        (SITE / "pdf").mkdir(exist_ok=True)
        (SITE / "notes").mkdir(exist_ok=True)
        for doc_id, result in results.items():
            note = result.get("format") == "markdown"
            if result.get("format") != "link":
                copy_output(doc_id, note)
            add_to_catalog(catalog, doc_id, result["fiche"], note)
        sort_catalog(catalog, manual_order())
        path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        git(SITE, "add", "--all", "pdf", "data/catalog.json", *(["notes"] if any((SITE / "notes").iterdir()) or git(SITE, "ls-files", "notes") else []))
        if not git(SITE, "status", "--porcelain").strip():
            return
        git(SITE, "commit", "-m", "fiches : mise à jour de " + ", ".join(sorted(results)) if results else "catalogue : organisation du site")
        try:
            git(SITE, "push", "origin", "HEAD:main")
            return
        except subprocess.CalledProcessError as error:
            if attempt == 2:
                raise RuntimeError(error.stderr) from error


def publish():
    results = json.loads((OUT / "results.json").read_text(encoding="utf-8"))
    folders = dict(documents())
    results = {i: r for i, r in results.items() if i in folders}
    if not results:
        print("Aucun document à publier : seul l'ordre des modules est vérifié.")
        publish_site({})
        return
    good = {i: r for i, r in results.items() if r["ok"] and valid_output(i, r)}
    if good:
        publish_site(good)
    for doc_id, result in results.items():
        status = folders[doc_id] / "build.json"
        status.unlink(missing_ok=True)  # ne jamais écrire à travers un lien symbolique
        record = {"ok": doc_id in good, "files": result["files"], "log": result["log"], "date": result["date"]}
        status.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        git(SOURCES, "add", f"docs/{doc_id}/build.json")
    git(SOURCES, "commit", "-m", "compilation : " + ", ".join(sorted(results)))
    git(SOURCES, "pull", "--rebase", "origin", "main")
    git(SOURCES, "push", "origin", "HEAD:main")
    if len(good) != len(results):
        raise SystemExit("Au moins une fiche n'a pas compilé.")


# ---------- Aperçu à la demande (branche « preview » du dépôt privé) : rien n'est publié ----------

def preview_request():
    request = json.loads((SOURCES / "preview" / "request.json").read_text(encoding="utf-8"))
    doc_id, nonce = request.get("id"), request.get("nonce")
    if not (isinstance(doc_id, str) and ID.fullmatch(doc_id) and isinstance(nonce, str) and len(nonce) < 80):
        raise SystemExit("Demande d'aperçu invalide.")
    return doc_id, nonce


def preview():
    OUT.mkdir(parents=True, exist_ok=True)
    doc_id, nonce = preview_request()
    ok, log, _, _ = compile_doc(dict(documents())[doc_id], OUT)
    (OUT / "result.json").write_text(json.dumps({"id": doc_id, "nonce": nonce, "ok": ok, "log": log}), encoding="utf-8")


def preview_save():
    doc_id, nonce = preview_request()
    folder = SOURCES / "preview"
    for old in [*folder.glob("*.pdf"), folder / "result.json"]:
        old.unlink(missing_ok=True)
    result = json.loads((OUT / "result.json").read_text(encoding="utf-8"))
    result["ok"] = bool(result.get("ok")) and valid_pdf(OUT / f"{doc_id}.pdf")
    result["nonce"], result["id"] = nonce, doc_id
    if result["ok"]:
        shutil.copyfile(OUT / f"{doc_id}.pdf", folder / f"{doc_id}.pdf")
    (folder / "result.json").write_text(json.dumps(result, ensure_ascii=False) + "\n", encoding="utf-8")
    git(SOURCES, "add", "--all", "preview")
    git(SOURCES, "commit", "-m", f"aperçu compilé : {doc_id}")
    try:
        git(SOURCES, "push", "origin", "HEAD:preview")
    except subprocess.CalledProcessError:
        print("Une demande plus récente a remplacé celle-ci.")


if __name__ == "__main__":
    {"compile": compile_all, "publish": publish, "preview": preview, "preview-save": preview_save}[sys.argv[1]]()
