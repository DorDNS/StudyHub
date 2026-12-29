#!/usr/bin/env python3
"""Ajoute à l'éditeur les paquets Typst utilisés par tes fiches (à lancer sur ton ordinateur).

    python3 tools/typst-packages.py "/chemin/vers/StudyHub-sources"

L'aperçu en direct ne télécharge rien d'internet : les paquets sont copiés ici depuis le cache
de Typst (compile la fiche une fois avec Typst pour qu'ils y soient). Ensuite : git add typst,
git commit, git push.
"""
import json
import os
import re
import shutil
import sys
from pathlib import Path

IMPORT = re.compile(r"@preview/([a-z0-9-]+):(\d+\.\d+\.\d+)")
SITE = Path(__file__).resolve().parent.parent
CACHES = [Path(os.environ.get("TYPST_PACKAGE_CACHE_PATH", "/nonexistent")),
          Path.home() / "Library/Caches/typst/packages", Path.home() / ".cache/typst/packages",
          Path(os.environ.get("LOCALAPPDATA", "/nonexistent")) / "typst/packages"]


def imports(folder):
    for file in folder.rglob("*.typ"):
        if "backups" not in file.parts:
            for line in file.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not line.lstrip().startswith("//") and "import" in line:
                    yield from IMPORT.findall(line)


def main():
    if len(sys.argv) != 2 or not (Path(sys.argv[1]) / "docs").is_dir():
        raise SystemExit(__doc__)
    target = SITE / "typst" / "packages"
    index_file = target / "index.json"
    index = json.loads(index_file.read_text(encoding="utf-8"))
    queue, added, missing = list(set(imports(Path(sys.argv[1]) / "docs"))), [], []
    while queue:
        name, version = queue.pop()
        key = f"preview/{name}/{version}"
        if key in index or key in missing:
            continue
        source = next((c / key for c in CACHES if (c / key / "typst.toml").is_file()), None)
        if source is None:
            missing.append(key)
            continue
        files = sorted(f.relative_to(source).as_posix() for f in source.rglob("*")
                       if f.is_file() and not f.is_symlink() and f.name != ".DS_Store")
        for relative in files:
            (target / key / relative).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / relative, target / key / relative)
        index[key] = files
        added.append(key)
        # dépendances du paquet : on lit son code, pas ses exemples ni sa documentation
        for file in (source / "src").rglob("*.typ"):
            queue += IMPORT.findall(file.read_text(encoding="utf-8", errors="ignore"))
        for file in source.glob("*.typ"):
            if file.name in ("lib.typ", "main.typ"):
                queue += IMPORT.findall(file.read_text(encoding="utf-8", errors="ignore"))
    index_file.write_text(json.dumps(index, ensure_ascii=False), encoding="utf-8")
    print("Ajoutés : " + (", ".join(added) or "aucun"))
    if missing:
        print("Absents du cache Typst : " + ", ".join(sorted(missing)))


if __name__ == "__main__":
    main()
