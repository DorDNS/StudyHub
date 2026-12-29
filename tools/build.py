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
from pathlib import Path

SOURCES = Path(os.environ.get("SOURCES_DIR", ".")).resolve()
SITE = Path(os.environ.get("SITE_DIR", "site")).resolve()
OUT = Path(os.environ.get("OUT_DIR", "out")).resolve()
FORCE = os.environ.get("FORCE") == "true"
ID = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
CATEGORIES = {"math", "cs", "phy", "gf"}
ENGINES = {"pdflatex": "-pdf", "xelatex": "-pdfxe", "lualatex": "-pdflua"}
MAX_PDF = 50 * 1024 * 1024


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
    if fmt == "markdown":
        return ["pandoc", "main.md", "--pdf-engine=typst", "-o", "main.pdf"]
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
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / "doc"
        shutil.copytree(folder, work, ignore=ignore)
        try:
            meta = json.loads((work / "doc.json").read_text(encoding="utf-8"))
            (work / "main.pdf").unlink(missing_ok=True)
            result = subprocess.run(command(meta, work), cwd=work, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, timeout=900)
            log = result.stdout.decode("utf-8", "replace")
            ok = result.returncode == 0 and (work / "main.pdf").is_file()
        except (OSError, ValueError, KeyError, AttributeError, subprocess.TimeoutExpired) as error:
            return False, str(error), {}
        if ok:
            shutil.copy(work / "main.pdf", out)
        fiche = meta.get("fiche")
        return ok, "" if ok else log[-6000:], fiche if isinstance(fiche, dict) else {}


def documents():
    for meta in sorted((SOURCES / "docs").glob("*/doc.json")):
        folder = meta.parent
        if ID.fullmatch(folder.name) and not folder.is_symlink() and not meta.is_symlink():
            yield folder.name, folder


def compile_all():
    OUT.mkdir(parents=True, exist_ok=True)
    results = {}
    for doc_id, folder in documents():
        files = inputs(doc_id)
        status = folder / "build.json"
        if not FORCE and status.is_file() and not status.is_symlink():
            try:
                if json.loads(status.read_text(encoding="utf-8"))["files"] == files:
                    continue
            except (ValueError, KeyError, TypeError):
                pass
        print(f"Compilation de {doc_id}", flush=True)
        ok, log, fiche = compile_doc(folder, OUT / f"{doc_id}.pdf")
        if not ok:
            print(log)
        results[doc_id] = {
            "ok": ok, "files": files, "log": log, "fiche": fiche,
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


def add_to_catalog(catalog, doc_id, fiche):
    fiches = catalog["fiches"]
    for top in fiches:
        for entry in [top, *top.get("items", [])]:
            if entry.get("id") == doc_id and "items" not in entry:
                entry["pdf"] = f"pdf/{doc_id}.pdf"
                if "url" in entry:  # le PDF remplace l'ancien lien externe
                    entry["previousUrl"] = entry.pop("url")
                return
    entry = {"id": doc_id, "title": text(fiche.get("title"), doc_id), "pdf": f"pdf/{doc_id}.pdf"}
    group = next((f for f in fiches if f.get("id") == fiche.get("parent") and "items" in f), None)
    if group:
        group["items"].append({"badge": "Fiche", **entry})
    else:
        semester = text(fiche.get("semester"), "S9")
        category = text(fiche.get("category"), "cs")
        fiches.append({**entry,
                       "semester": semester if re.fullmatch(r"S\d{1,2}", semester) else "S9",
                       "category": category if category in CATEGORIES else "cs"})


def publish_site(results):
    """Repart de la version distante à chaque essai, pour ne rien écraser."""
    for attempt in range(3):
        git(SITE, "fetch", "origin", "main")
        git(SITE, "reset", "--hard", "origin/main")
        path = SITE / "data" / "catalog.json"
        catalog = json.loads(path.read_text(encoding="utf-8"))
        (SITE / "pdf").mkdir(exist_ok=True)
        for doc_id, result in results.items():
            shutil.copyfile(OUT / f"{doc_id}.pdf", SITE / "pdf" / f"{doc_id}.pdf")
            add_to_catalog(catalog, doc_id, result["fiche"])
        path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        git(SITE, "add", "pdf", "data/catalog.json")
        if not git(SITE, "status", "--porcelain").strip():
            return
        git(SITE, "commit", "-m", "fiches : mise à jour de " + ", ".join(sorted(results)))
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
        print("Rien à publier.")
        return
    good = {i: r for i, r in results.items() if r["ok"] and valid_pdf(OUT / f"{i}.pdf")}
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


if __name__ == "__main__":
    {"compile": compile_all, "publish": publish}[sys.argv[1]]()
