// Éditeur des sources. Écrit uniquement dans le dépôt privé ; la publication est faite par GitHub Actions.
import { api, commit, configure, encode, readBlob, snapshot, toBase64 } from "./github.js";
import { FORMATS, formatOfFile, mainFile } from "./formats.js";
import { createEditor } from "./code-editor.js";

const TEXT_FILE = /\.(tex|typ|md|sty|cls|bib|txt|csv|json|ya?ml)$/i;
const MAX_UPLOAD = 10 * 1024 * 1024;

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const $ = (id) => document.getElementById(id);
const editor = createEditor($("code"), () => run(save));
const show = (text) => editor.set(text, FORMATS[doc.format].language(), doc.sha ? "" : "Collez votre code ou importez un fichier.");
let fiches = [];
let doc = null;      // fiche ouverte
let poll = null;
let busy = false;

/* ---------- Liste des fiches ---------- */

let drafts = []; // fiches présentes dans le dépôt privé, pas encore publiées

async function loadList() {
    const response = await fetch("data/catalog.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Impossible de lire le catalogue du site.");
    fiches = (await response.json()).fiches;
    const published = new Set(leaves().map((f) => f.id));
    const { docs } = await snapshot("_");
    drafts = await Promise.all(docs.filter((d) => ID.test(d.id) && !published.has(d.id))
        .map(async (d) => ({ id: d.id, title: d.id, ...JSON.parse(await readBlob(d.sha)).fiche, draft: true })));
}

const leaves = () => fiches.flatMap((f) => f.items
    ? f.items.map((i) => ({ ...i, course: f.title }))
    : [f]);
const allEntries = () => [...drafts, ...leaves()];

function drawList() {
    const query = $("doc-search").value.trim().toLowerCase();
    const items = allEntries()
        .filter((f) => `${f.id} ${f.title} ${f.subtitle || ""} ${f.course || ""}`.toLowerCase().includes(query))
        .map((f) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = [f.title, f.subtitle].filter(Boolean).join(" : ");
            const small = document.createElement("small");
            small.textContent = [f.course, f.id, f.draft ? "brouillon" : ""].filter(Boolean).join(" · ");
            button.append(small);
            button.setAttribute("aria-current", String(doc?.id === f.id));
            button.addEventListener("click", () => run(() => openDoc(f)));
            const li = document.createElement("li");
            li.append(button);
            return li;
        });
    $("doc-list").replaceChildren(...items);
}

function drawParents() {
    $("new-parent").replaceChildren(new Option("Page d'accueil", ""),
        ...fiches.filter((f) => f.items).map((f) => new Option(f.title, f.id)));
}

/* ---------- Éditeur ---------- */

const dirty = () => doc !== null && (editor.get() !== doc.loaded
    || Object.entries(doc.drafts).some(([format, d]) => format !== doc.format && d.text !== d.loaded));
const confirmLoss = () => !dirty() || confirm("Les modifications non enregistrées seront perdues. Continuer ?");

async function openDoc(entry) {
    if (!confirmLoss()) return;
    clearTimeout(poll);
    const state = await snapshot(entry.id);
    const meta = state.files["doc.json"] ? JSON.parse(await readBlob(state.files["doc.json"])) : {};
    const format = FORMATS[meta.format] ? meta.format : "latex";
    const main = mainFile(format);
    const exists = Boolean(state.files[main]);
    const text = exists ? await readBlob(state.files[main]) : "";

    doc = {
        id: entry.id, entry, meta, format, savedFormat: exists ? format : null,
        engine: meta.engine || "pdflatex", path: main, sha: state.files[main] || null,
        loaded: text, files: state.files, drafts: {},
    };
    $("editor").hidden = false;
    $("doc-title").textContent = [entry.title, entry.subtitle].filter(Boolean).join(" : ");
    show(text);
    $("preview").hidden = true;
    $("format").value = format;
    $("engine").value = doc.engine;
    setPdf(entry.pdf);
    drawFiles();
    drawList();
    await showBuild(state);
}

function drawFiles() {
    const main = mainFile(doc.format);
    const others = Object.keys(doc.files).filter((path) =>
        TEXT_FILE.test(path) && path !== "doc.json" && path !== "build.json"
        && !path.startsWith("backups/") && !(formatOfFile(path) && path === mainFile(formatOfFile(path))));
    $("file").replaceChildren(...[main, ...others.sort()].map((p) => new Option(p, p)));
    $("file").value = doc.path;

    const backups = Object.keys(doc.files).filter((p) => p.startsWith("backups/")).sort().reverse();
    $("backups").replaceChildren(...(backups.length
        ? backups.map((p) => new Option(p.slice("backups/".length).replace("__", "  "), p))
        : [new Option("Aucune sauvegarde", "")]));
    $("restore").disabled = !backups.length;

    $("engine-label").hidden = doc.format !== "latex";
    const switching = doc.savedFormat && doc.savedFormat !== doc.format;
    $("switch-warning").hidden = !switching;
    $("switch-warning").textContent = switching
        ? `Changement de format : ce code remplacera ${mainFile(doc.savedFormat)}. L'ancienne version sera gardée dans les sauvegardes.`
        : "";
}

async function changeFormat(format) {
    if (doc.path !== mainFile(doc.format)) await changeFile(mainFile(doc.format));
    if (doc.path !== mainFile(doc.format)) { $("format").value = doc.format; return; }
    // Le texte de chaque format est mémorisé tant que la fiche reste ouverte
    doc.drafts[doc.format] = { text: editor.get(), loaded: doc.loaded, sha: doc.sha };
    const draft = doc.drafts[format] || { text: FORMATS[format].template, loaded: FORMATS[format].template, sha: doc.files[mainFile(format)] || null };
    doc.format = format;
    doc.path = mainFile(format);
    doc.loaded = draft.loaded;
    doc.sha = draft.sha;
    show(draft.text);
    drawFiles();
}

async function changeFile(path) {
    if (!confirmLoss()) { $("file").value = doc.path; return; }
    const sha = doc.files[path] || null;
    const text = sha ? await readBlob(sha) : "";
    Object.assign(doc, { path, sha, loaded: text });
    show(text);
    $("file").value = path;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function save() {
    const text = editor.get();
    if (!text.trim()) throw new Error("Le code est vide : rien n'a été enregistré.");
    const id = doc.id;
    const prefix = `docs/${id}/`;
    const state = await snapshot(id);
    if ((state.files[doc.path] || null) !== doc.sha) {
        throw new Error("Ce fichier a changé sur GitHub depuis son ouverture. Copiez votre texte puis rouvrez la fiche.");
    }
    const changes = [{ path: prefix + doc.path, base64: encode(text) }];
    const isMain = doc.path === mainFile(doc.format);
    const previous = isMain && doc.savedFormat ? mainFile(doc.savedFormat) : doc.path;

    // Sauvegarde de la version remplacée
    if (state.files[previous] && (previous !== doc.path || await readBlob(state.files[previous]) !== text)) {
        changes.push({ path: `${prefix}backups/${stamp()}__${previous.replaceAll("/", "~")}`, sha: state.files[previous] });
    }
    if (isMain && previous !== doc.path && state.files[previous]) {
        changes.push({ path: prefix + previous, sha: null });
    }
    changes.push({
        path: `${prefix}doc.json`,
        base64: encode(JSON.stringify({
            ...doc.meta, format: isMain ? doc.format : doc.savedFormat || doc.format, engine: $("engine").value,
        }, null, 2) + "\n"),
    });
    await commit(state, changes, `${id} : mise à jour (${doc.format})`);

    const after = await snapshot(id);
    Object.assign(doc, { files: after.files, sha: after.files[doc.path], loaded: text, engine: $("engine").value, drafts: {} });
    doc.meta = JSON.parse(await readBlob(after.files["doc.json"]));
    if (isMain) doc.savedFormat = doc.format;
    drawFiles();
    say("Enregistré. La compilation démarre sur GitHub Actions.");
    await showBuild(after);
}

async function attach(files) {
    const state = await snapshot(doc.id);
    const changes = [];
    for (const file of files) {
        if (file.size > MAX_UPLOAD) throw new Error(`${file.name} dépasse 10 Mo.`);
        if (/^(main\.(tex|typ|md)|doc\.json|build\.json)$/i.test(file.name) || file.name.startsWith(".")) {
            throw new Error(`${file.name} est un nom réservé.`);
        }
        changes.push({
            path: `docs/${doc.id}/${file.name}`,
            base64: toBase64(new Uint8Array(await file.arrayBuffer())),
        });
    }
    await commit(state, changes, `${doc.id} : pièces jointes`);
    const after = await snapshot(doc.id);
    doc.files = after.files;
    if (doc.path !== mainFile(doc.format)) doc.sha = after.files[doc.path];
    drawFiles();
    say(`${changes.length} fichier(s) ajouté(s).`);
}

async function restore() {
    const path = $("backups").value;
    if (!path || !confirmLoss()) return;
    const original = path.split("__")[1].replaceAll("~", "/");
    const text = await readBlob(doc.files[path]);
    const format = Object.keys(FORMATS).find((f) => original === mainFile(f));
    doc.loaded = editor.get(); // déjà confirmé ci-dessus
    if (format && format !== doc.format) {
        await changeFormat(format);
        $("format").value = format;
    } else {
        await changeFile(original);
    }
    show(text);
    doc.loaded = doc.loaded === text ? "" : doc.loaded;
    say("Sauvegarde chargée dans l'éditeur. Enregistrez pour la publier.");
}

/* ---------- État de compilation ---------- */

// Fichiers qui déclenchent une compilation (même règle que scripts/build.py)
const inputs = (files) => Object.entries(files)
    .filter(([p]) => p !== "build.json" && !p.startsWith("backups/"))
    .sort(([a], [b]) => (a < b ? -1 : 1));

async function showBuild(state, attempt = 0) {
    clearTimeout(poll);
    const id = doc.id;
    const report = (text, log = "") => {
        const match = FORMATS[doc.format].errorLine.exec(log);
        $("goto").hidden = !match;
        if (match) {
            $("goto").textContent = `Aller à la ligne ${match[1]}`;
            $("goto").dataset.line = match[1];
        }
        $("build-state").textContent = text;
        $("build-log").textContent = log;
        $("build-log").hidden = !log;
    };
    if (!state.files["doc.json"]) return report("Aucune source enregistrée.");
    const status = state.files["build.json"] ? JSON.parse(await readBlob(state.files["build.json"])) : null;
    if (doc?.id !== id) return;
    const current = status && JSON.stringify(Object.entries(status.files).sort(([a], [b]) => (a < b ? -1 : 1)))
        === JSON.stringify(inputs(state.files));
    if (current) {
        if (status.ok) {
            setPdf(`pdf/${id}.pdf`);
            if (status.imported) return report("Source importée. Le PDF en ligne sera remplacé à la prochaine modification.");
            return report(`Compilé le ${new Date(status.date).toLocaleString("fr-FR")}. La mise en ligne du PDF prend encore un instant.`);
        }
        return report("La compilation a échoué. L'ancien PDF reste en ligne.", status.log);
    }
    if (attempt >= 60) return report("Toujours en attente. Consultez l'onglet Actions du dépôt privé.");
    report("Compilation en attente ou en cours...");
    poll = setTimeout(() => run(async () => showBuild(await snapshot(id), attempt + 1), false), 10000);
}

/* ---------- Aperçu ---------- */

function setPdf(path) {
    const safe = /^pdf\/[\w-]+\.pdf$/.test(path || "");
    if (safe) $("pdf-link").href = path;
    else $("pdf-link").removeAttribute("href");
    $("pdf-link").hidden = !safe;
    $("preview-toggle").hidden = !safe;
}

function togglePreview() {
    const frame = $("preview");
    frame.hidden = !frame.hidden;
    if (!frame.hidden) frame.src = `${$("pdf-link").getAttribute("href")}?t=${Date.now()}`;
}

/* ---------- Nouvelle fiche ---------- */

async function createFiche() {
    const id = $("new-id").value.trim();
    const title = $("new-title").value.trim();
    const parent = $("new-parent").value;
    const used = [...fiches.map((f) => f.id), ...allEntries().map((f) => f.id)];
    if (!ID.test(id) || used.includes(id)) throw new Error(`L'identifiant ${id} est invalide ou existe déjà.`);
    if (!confirmLoss()) return;

    // La fiche n'est écrite qu'au premier enregistrement, et publiée après une compilation réussie
    const fiche = parent ? { title, parent } : { title, semester: $("new-semester").value, category: $("new-category").value };
    drafts.unshift({ id, ...fiche, draft: true });
    doc = null;
    $("new-form").reset();
    $("new-form").hidden = true;
    await openDoc(drafts[0]);
    doc.meta = { fiche };
    say("Brouillon créé. Enregistrez une source pour le conserver et le publier.");
}

/* ---------- Interface ---------- */

function say(text, error = false) {
    $("message").textContent = text;
    $("message").className = error ? "error" : "";
    $("message").hidden = !text;
}

// Exécute une action, bloque les boutons pendant ce temps et affiche les erreurs
async function run(action, lock = true) {
    if (lock && busy) return;
    const buttons = [...document.querySelectorAll("button")];
    if (lock) { busy = true; say(""); buttons.forEach((b) => (b.disabled = true)); }
    try {
        await action();
    } catch (error) {
        say(error.status === 401 ? "Jeton refusé ou expiré." : error.message, true);
    } finally {
        if (lock) {
            busy = false;
            buttons.forEach((b) => (b.disabled = false));
            if (doc) $("restore").disabled = !$("backups").value;
        }
    }
}

async function connect(settings) {
    configure(settings);
    const repo = await api("");
    if (!repo.private) throw new Error("Le dépôt des sources est public. Passez-le en privé avant de continuer.");
    await loadList();
    $("login").hidden = true;
    $("app").hidden = false;
    $("logout").hidden = false;
    $("token").value = "";
    drawParents();
    drawList();
}

$("login").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() => connect({
        owner: $("owner").value.trim(), repo: $("source-repo").value.trim(), token: $("token").value.trim(),
    }));
});
$("logout").addEventListener("click", () => {
    if (!confirmLoss()) return;
    doc = null; // le jeton n'est gardé qu'en mémoire : recharger la page l'efface
    location.reload();
});
$("new-toggle").addEventListener("click", () => ($("new-form").hidden = !$("new-form").hidden));
$("new-form").addEventListener("submit", (event) => { event.preventDefault(); run(createFiche); });
$("doc-search").addEventListener("input", drawList);
$("format").addEventListener("change", () => run(() => changeFormat($("format").value)));
$("file").addEventListener("change", () => run(() => changeFile($("file").value)));
$("save").addEventListener("click", () => run(save));
$("restore").addEventListener("click", () => run(restore));
$("rebuild-status").addEventListener("click", () => run(async () => showBuild(await snapshot(doc.id))));
$("attach").addEventListener("change", (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    run(() => attach(files));
});
$("import").addEventListener("change", (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    run(async () => {
        const format = formatOfFile(file.name);
        if (!format) throw new Error("Seuls les fichiers .tex, .typ et .md peuvent être importés.");
        const text = await file.text();
        if (!confirmLoss()) return;
        doc.loaded = editor.get();
        if (format !== doc.format) {
            await changeFormat(format);
            $("format").value = format;
        }
        const before = doc.loaded;
        show(text);
        doc.loaded = before === text ? "" : before;
    });
});
$("preview-toggle").addEventListener("click", togglePreview);
$("goto").addEventListener("click", () => editor.goToLine(Number($("goto").dataset.line)));
document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "s" && doc) {
        event.preventDefault();
        run(save);
    }
});
window.addEventListener("beforeunload", (event) => { if (dirty()) event.preventDefault(); });

// Refuse d'être affichée dans une autre page ou pilotée par la page qui l'a ouverte
if (window.top !== window.self || window.opener) {
    document.body.replaceChildren("Ouvrez l'éditeur directement dans un nouvel onglet.");
}
