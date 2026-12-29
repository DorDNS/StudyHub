# Éditeur de fiches : mise en route

`admin.html` modifie les sources, stockées dans le dépôt privé `StudyHub-sources`.
GitHub Actions compile et publie les PDF dans ce dépôt. Les visiteurs ne voient que les PDF.

## 1. Publier le site

    git rm --cached .DS_Store
    git add -A
    git commit -m "feat: éditeur de sources et catalogue"
    git switch main
    git merge editeur-sources
    git push

## 2. Créer le dépôt privé

Sur GitHub, créez `StudyHub-sources` en **Private**, sans README.
Le dossier `StudyHub-sources` est déjà prêt (avec vos sources) dans `Desktop/LaTeX Docs`.
Ajoutez-y le workflow `build.yml`, fourni à part, puis poussez :

    cd ~/Desktop/"LaTeX Docs"/StudyHub-sources
    mkdir -p .github/workflows
    cp ~/Downloads/build.yml .github/workflows/
    git init -b main
    git add -A
    git commit -m "init"
    git remote add origin https://github.com/DorDNS/StudyHub-sources.git
    git push -u origin main

Ce premier envoi ne recompile rien : les PDF en ligne restent ceux d'aujourd'hui.

## 3. Créer deux jetons "fine-grained"

GitHub : Settings, Developer settings, Personal access tokens, Fine-grained tokens.

| Jeton | Seul dépôt autorisé | Permission | Où le mettre |
|---|---|---|---|
| Publication | `StudyHub` | Contents : Read and write | secret `PUBLISH_TOKEN` de `StudyHub-sources` |
| Éditeur | `StudyHub-sources` | Contents : Read and write | saisi dans `admin.html` |

N'ajoutez aucune autre permission (surtout pas "Workflows"). Fixez une expiration et gardez
le jeton de l'éditeur dans un gestionnaire de mots de passe.

## 4. Vérifier la compilation

Dans `StudyHub-sources`, onglet Actions, "Compiler les fiches", "Run workflow" avec `force`.
Cela recompile les 17 fiches LaTeX avec la version de TeX Live de GitHub. Comparez quelques PDF.

## Sécurité : ce qui est couvert et ce qui ne l'est pas

Couvert : sources privées ; jeton de l'éditeur limité à un dépôt et jamais enregistré ;
compilation sans aucun secret ; script de publication hors de portée du jeton de l'éditeur ;
politique de sécurité (CSP) sur les pages ; aucune dépendance chargée depuis un CDN dans l'éditeur.

À savoir :
- Tous vos sites `dordns.github.io/...` partagent la même origine. N'y publiez pas de script non fiable.
- GitHub Pages ne permet pas de régler les en-têtes HTTP.
- Quiconque obtient le jeton de l'éditeur peut lire vos sources et faire publier un PDF.
  En cas de doute, révoquez-le sur GitHub.
- Activez la double authentification sur votre compte GitHub.
- L'image `texlive/texlive:latest` n'est pas figée.
- Les polices viennent de Google Fonts, qui reçoit donc l'adresse IP des visiteurs.

## Aperçus, fiches Markdown et import HackMD

- **Typst** : aperçu en direct dans le navigateur. Si une fiche utilise un nouveau paquet :
  `python3 tools/typst-packages.py "/chemin/vers/StudyHub-sources"`, puis commit et push.
- **Markdown** : aperçu en direct, syntaxe HackMD. La publication crée une page `note.html?id=...`
  (pas de PDF). Non pris en charge : `fretboard`. PlantUML est dessiné par `www.plantuml.com`,
  qui reçoit donc le texte du diagramme.
- **LaTeX** : bouton "Compiler". Copiez `tools/workflows/preview.yml` dans
  `StudyHub-sources/.github/workflows/`, puis commit et push. L'aperçu passe par la branche
  `preview` du dépôt privé et ne publie rien.
- **Importer HackMD** (une fois) :
  `python3 tools/import-hackmd.py "/chemin/vers/StudyHub-sources"`, vérifiez, puis
  `git add docs`, commit et push dans le dépôt privé.

## Créer un document

"+ Nouveau document" : semestre, module (nom, code, UE), type, format, dossiers. Le document est
un brouillon privé, visible dans l'éditeur seulement, jusqu'au clic sur "Publier".
Les images vont dans `images/` : importez-les, puis "Insérer dans le code".

## Modifier l'éditeur

Le code est dans `editor/src`. Après modification :

    cd editor && npm ci && npm run build

Pour ajouter un format : une entrée dans `editor/src/formats.js`, une commande dans
`tools/build.py`, une option dans `admin.html`.

## Aperçu local

    python3 -m http.server
