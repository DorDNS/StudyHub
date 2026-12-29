#!/usr/bin/env python3
"""Importe les notes HackMD du catalogue dans le dépôt privé des sources (à lancer sur ton ordinateur).

    python3 tools/import-hackmd.py "/chemin/vers/StudyHub-sources"

Chaque lien HackMD devient docs/<id>/main.md, avec ses images dans docs/<id>/images/.
Les notes déjà importées sont laissées telles quelles (--force pour les reprendre).
Ensuite : git add docs, git commit, git push. GitHub Actions publie les pages.
"""
import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

HOST = "https://hackmd.io"
ID = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg"}
IMAGE = re.compile(r'(!\[[^\]]*\]\(\s*|<img\s[^>]*?src=["\'])((?:https://(?:hackmd\.io|i\.imgur\.com)|(?=/_uploads/))[^\s)"\'>]+)')


def fetch(url, limit=10 * 1024 * 1024):
    request = urllib.request.Request(url, headers={"User-Agent": "StudyHub-import"})
    with urllib.request.urlopen(request, timeout=60) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("fichier de plus de 10 Mo")
        return data, response.headers.get_content_type(), response.geturl()


def notes(catalog):
    for top in catalog["fiches"]:
        for entry in top.get("items", [top]):
            url = entry.get("url") or entry.get("previousUrl") or ""
            if url.startswith(HOST + "/") and ID.fullmatch(entry.get("id", "")):
                title = " · ".join(filter(None, [entry.get("title"), entry.get("subtitle")]))
                yield entry["id"], url.split("?")[0].split("#")[0].rstrip("/"), title


def import_note(folder, url, title):
    data, kind, final = fetch(url + "/download")
    if kind == "text/html":
        raise ValueError("la note n'est pas publique (page de connexion reçue)")
    text = data.decode("utf-8").replace("\r\n", "\n")
    images, saved, missing = folder / "images", {}, []

    def local(match):
        source = match[2]
        absolute = urllib.parse.urljoin(HOST, source)
        if absolute not in saved:
            try:
                content, image_kind, _ = fetch(absolute)
                name = f"{len(saved) + 1}.{TYPES[image_kind]}"
                images.mkdir(parents=True, exist_ok=True)
                (images / name).write_bytes(content)
                saved[absolute] = f"images/{name}"
            except Exception as error:  # l'image reste liée à son adresse d'origine
                missing.append(f"{source} ({error})")
                saved[absolute] = absolute
        return match[1] + saved[absolute]

    text = IMAGE.sub(local, text)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "main.md").write_text(text, encoding="utf-8")
    meta = {"format": "markdown", "fiche": {"title": title}}
    (folder / "doc.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return len([v for v in saved.values() if v.startswith("images/")]), missing


def main():
    arguments = [a for a in sys.argv[1:] if a != "--force"]
    if len(arguments) != 1 or not (Path(arguments[0]) / "docs").is_dir():
        raise SystemExit(__doc__)
    sources = Path(arguments[0])
    catalog = json.loads((Path(__file__).resolve().parent.parent / "data" / "catalog.json").read_text(encoding="utf-8"))
    done, failed = 0, []
    for doc_id, url, title in notes(catalog):
        folder = sources / "docs" / doc_id
        if (folder / "doc.json").exists() and "--force" not in sys.argv:
            print(f"{doc_id} : déjà présent, ignoré")
            continue
        try:
            count, missing = import_note(folder, url, title)
            done += 1
            print(f"{doc_id} : importé ({count} images)")
            for item in missing:
                print(f"    image non récupérée : {item}")
        except Exception as error:
            failed.append(doc_id)
            print(f"{doc_id} : ÉCHEC, {error}")
    print(f"\n{done} note(s) importée(s), {len(failed)} échec(s){' : ' + ', '.join(failed) if failed else ''}.")


if __name__ == "__main__":
    main()
