// Éditeur des sources. Écrit uniquement dans le dépôt privé ; la publication est faite par GitHub Actions.
import { api, commit, commitPreview, configure, encode, readBlob, readBytes, snapshot, toBase64 } from "./github.js";
import { FORMATS, formatOfFile, mainFile } from "./formats.js";
import { createEditor } from "./code-editor.js";
import { createTypstPreview } from "./typst-preview.js";

const TEXT_FILE = /\.(tex|typ|md|sty|cls|bib|txt|csv|json|ya?ml|toml|xml|tikz|bst)$/i;
const IMAGE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
const MAX_UPLOAD = 10 * 1024 * 1024;
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED = /^(main\.(tex|typ|md)|doc\.json|build\.json)$/i;
const LABELS = { methods: "Fiche Méthodes", formulas: "Formulaire", handout: "Polycopié", recap: "Récap", revision: "Fiche de Révisions", notes: "Notes", online: "Cours en ligne" };
const EXT = { typst: ".typ", latex: ".tex", markdown: ".md" };

const $ = (id) => document.getElementById(id);
const editor = createEditor($("code"), () => run(save), () => edited());
const typst = createTypstPreview($("typst-view"), typstReport);

let catalog = [];
let drafts = [];      // fiches du dépôt privé pas encore dans le catalogue
let tree = {};        // chemin complet -> sha
let doc = null;       // fiche ouverte
let poll = null, latexPoll = null, timer = null;
let busy = false;
let mode = "live";    // aperçu en direct ou version publiée
const open = new Set();

/* ---------- Liste des fiches ---------- */

const codeOf = (f) => f.code || (/^(sm|sp|te|ti|fe|st)\d\w*$/.test(f.id) ? f.id.toUpperCase() : "");

async function loadCatalog() {
    const response = await fetch("data/catalog.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Impossible de lire le catalogue du site.");
    catalog = (await response.json()).fiches;
}

async function refreshTree() {
    const state = await snapshot("_");
    tree = state.all;
    const known = new Set(catalog.flatMap((f) => (f.items || [f]).map((e) => e.id)));
    drafts = await Promise.all(state.docs.filter((d) => ID.test(d.id) && !known.has(d.id))
        .map(async (d) => ({ id: d.id, ...JSON.parse(await readBlob(d.sha)).fiche, draft: true })));
    return state;
}

// Matières : celles du catalogue, plus les brouillons rattachés ou isolés
function subjects() {
    const list = catalog.map((f) => ({
        key: f.id, name: f.title, code: codeOf(f), semester: f.semester, fiche: f,
        docs: (f.items || [f]).map((e) => ({ ...e, label: e === f ? LABELS[e.kind] || "Fiche" : [e.title, e.subtitle].filter(Boolean).join(" · ") })),
    }));
    for (const draft of [...drafts, ...(doc?.entry.draft && !drafts.some((d) => d.id === doc.id) ? [doc.entry] : [])]) {
        const parent = list.find((s) => s.key === draft.parent);
        const item = { ...draft, label: draft.label || draft.title || draft.id };
        if (parent) parent.docs.push(item);
        else list.push({ key: draft.id, name: draft.title || draft.id, code: "", semester: draft.semester || "S9", fiche: draft, docs: [item] });
    }
    return list.sort((a, b) => Number(a.semester?.slice(1)) - Number(b.semester?.slice(1)));
}

const formatIn = (id) => Object.keys(EXT).find((f) => tree[`docs/${id}/main${EXT[f]}`]);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(className, text, action) {
    const node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
}

function drawList() {
    const query = $("doc-search").value.trim().toLowerCase();
    const nodes = [];
    let semester = "";
    for (const subject of subjects()) {
        const hit = `${subject.name} ${subject.code} ${subject.key}`.toLowerCase().includes(query);
        const docs = hit ? subject.docs : subject.docs.filter((d) => `${d.label} ${d.id}`.toLowerCase().includes(query));
        if (!docs.length) continue;
        if (subject.semester !== semester) {
            semester = subject.semester;
            nodes.push(el("h2", "semester s" + semester.replace(/\D/g, ""), semester));
        }
        const expanded = query ? true : open.has(subject.key);
        const head = button("subject", "", () => {
            if (open.has(subject.key)) open.delete(subject.key); else open.add(subject.key);
            drawList();
        });
        head.setAttribute("aria-expanded", String(expanded));
        head.append(el("span", "sign", expanded ? "-" : "+"), el("span", "name", subject.name), el("span", "count", String(subject.docs.length)));
        nodes.push(head);
        if (!expanded) continue;
        const group = el("div", "documents");
        for (const entry of docs) {
            const format = formatIn(entry.id);
            const item = button("document", "", () => run(() => openDoc(entry, subject)));
            item.setAttribute("aria-current", String(doc?.id === entry.id));
            item.title = entry.label;
            item.append(el("span", "name", entry.label),
                el("small", "", entry.draft ? "brouillon" : format ? EXT[format] : entry.url?.includes("hackmd") ? "HackMD" : "PDF"));
            group.append(item);
        }
        nodes.push(group);
    }
    $("doc-list").replaceChildren(...nodes);
}

/* ---------- Fiche ouverte ---------- */

const prefix = () => `docs/${doc.id}/`;
const main = () => mainFile(doc.format);
const changed = (b) => b.text !== b.loaded;
const dirty = () => doc !== null && ([...doc.buffers.values()].some(changed) || (doc.savedFormat && doc.savedFormat !== doc.format)
    || (doc.format === "latex" && doc.engine !== doc.savedEngine));
const confirmLoss = () => !dirty() || confirm("Les modifications non enregistrées seront perdues. Continuer ?");


async function openDoc(entry, subject) {
    if (!confirmLoss()) return;
    clearTimeout(poll);
    clearTimeout(latexPoll);
    const state = await snapshot(entry.id);
    tree = state.all;
    const meta = state.files["doc.json"] ? JSON.parse(await readBlob(state.files["doc.json"])) : {};
    const hackmd = !state.files["doc.json"] && entry.url?.includes("hackmd");
    const format = FORMATS[meta.format] ? meta.format : entry.draft ? entry.format || "typst" : hackmd ? "markdown" : "typst";
    const exists = Boolean(state.files[mainFile(format)]);
    doc = {
        id: entry.id, entry, subject, meta, format, savedFormat: exists ? format : null,
        engine: meta.engine || "pdflatex", savedEngine: meta.engine || "pdflatex",
        files: state.files, buffers: new Map(), path: null,
    };
    open.add(subject.key);
    $("editor").hidden = false;
    $("empty").hidden = true;
    $("doc-code").textContent = subject.code;
    $("doc-code").hidden = !subject.code;
    $("doc-title").textContent = subject.docs.length > 1 || entry.draft ? `${subject.name} · ${entry.label}` : subject.name;
    $("engine").value = doc.engine;
    closePanel();
    resetLatex();
    timing("chargement de la fiche...");
    $("page-number").textContent = "";
    await showFile(mainFile(format));
    drawList();
    drawStatus();
    await showBuild(state);
}

async function buffer(path) {
    if (!doc.buffers.has(path)) {
        const sha = doc.files[path] || null;
        const template = path === main() ? FORMATS[doc.format].template : "";
        const text = sha ? await readBlob(sha) : template;
        doc.buffers.set(path, { text, loaded: text, sha });
    }
    return doc.buffers.get(path);
}

async function showFile(path) {
    const content = await buffer(path);
    doc.path = path;
    const language = formatOfFile(path) || doc.format;
    editor.set(content.text, FORMATS[language].language(), content.sha ? "" : "Collez votre code ou importez un fichier.");
    drawFiles();
    refreshPreview(0);
}

function visibleFiles() {
    const all = new Set([main(), ...Object.keys(doc.files), ...doc.buffers.keys()]);
    return [...all].filter((p) => p !== "doc.json" && p !== "build.json" && !p.startsWith("backups/")
        && !(formatOfFile(p) && p === mainFile(formatOfFile(p)) && p !== main())
        && (doc.files[p] || p === main() || doc.buffers.get(p)?.loaded === null));
}

function drawFiles() {
    const files = visibleFiles().sort((a, b) => (a === main() ? -1 : b === main() ? 1 : a.localeCompare(b, "fr", { numeric: true })));
    const folders = new Map([["", []]]);
    for (const path of files) {
        const cut = path.lastIndexOf("/");
        const folder = cut < 0 ? "" : path.slice(0, cut + 1);
        if (!folders.has(folder)) folders.set(folder, []);
        folders.get(folder).push(path);
    }
    const nodes = [];
    for (const [folder, paths] of folders) {
        if (folder) nodes.push(el("div", "folder", folder));
        for (const path of paths) {
            const name = path.slice(folder.length);
            const content = doc.buffers.get(path);
            const item = button("file", content && changed(content) ? `${name} *` : name, () => {
                if (TEXT_FILE.test(path)) run(() => showFile(path));
                else say(`${name} est un fichier binaire : il est utilisé à la compilation mais ne s'édite pas ici.`);
            });
            item.title = path;
            item.setAttribute("aria-current", String(path === doc.path));
            nodes.push(item);
        }
    }
    $("file-list").replaceChildren(...nodes);
    document.querySelectorAll("[data-format]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.format === doc.format)));
    const switching = doc.savedFormat && doc.savedFormat !== doc.format;
    $("switch-warning").hidden = !switching;
    $("switch-warning").textContent = switching
        ? `Changement de format : ${main()} remplacera ${mainFile(doc.savedFormat)} à l'enregistrement. L'ancienne version sera gardée dans les versions.`
        : "";
}

function drawStatus() {
    $("saved").textContent = dirty() ? "Non enregistré" : doc.savedFormat ? "Enregistré" : "Nouveau";
}

function edited() {
    const content = doc.buffers.get(doc.path);
    const before = changed(content);
    content.text = editor.get();
    if (before !== changed(content)) drawFiles();
    drawStatus();
    refreshPreview();
}

async function changeFormat(format) {
    if (format === doc.format) return;
    doc.format = format;
    resetLatex();
    await showFile(mainFile(format));
    drawList();
    drawStatus();
}

/* ---------- Aperçu ---------- */

function refreshPreview(delay) {
    if (!doc) return;
    const markdown = doc.format === "markdown";
    clearTimeout(timer);
    timer = setTimeout(preview, delay ?? (markdown ? 250 : 120));
    const live = mode === "live";
    $("typst-view").hidden = !(live && doc.format === "typst");
    $("markdown-view").hidden = !(live && markdown);
    $("latex-view").hidden = !(live && doc.format === "latex");
    $("published-view").hidden = live;
    $("zoom").hidden = !(live && doc.format === "typst");
    $("compile").hidden = !(live && doc.format === "latex");
    $("page-number").hidden = !(live && doc.format === "typst");
    document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
    if (doc.format === "latex" && live) timing("à la demande");
    if (!live) drawPublished();
}

// Contenu actuel de tous les fichiers de la fiche, modifications non enregistrées comprises
async function currentFiles(filter = () => true) {
    const files = new Map();
    const paths = new Set([...Object.keys(doc.files), ...doc.buffers.keys()]);
    await Promise.all([...paths].filter((p) => !p.startsWith("backups/") && p !== "build.json" && filter(p)).map(async (path) => {
        const content = doc.buffers.get(path);
        files.set(path, content ? new TextEncoder().encode(content.text) : await readBytes(doc.files[path]));
    }));
    return files;
}

async function preview() {
    const current = doc;
    if (!current || mode !== "live") return;
    try {
        if (current.format === "typst") {
            const files = await currentFiles();
            if (doc === current) await typst.update(current.id, files);
        } else if (current.format === "markdown") await drawMarkdown();
    } catch (error) {
        timing(error.message, true);
    }
}

function timing(text, error = false) {
    $("timing").textContent = text;
    $("timing").classList.toggle("error", error);
}

function typstReport(report) {
    if (report.pages !== undefined) { $("page-number").textContent = report.pages; return; }
    if (report.loading) return timing("chargement du compilateur et de la fiche...");
    if (report.error) return timing(report.error, true);
    if (doc?.format !== "typst") return;
    const errors = report.diagnostics.filter((d) => /(^|\s)error:/.test(d));
    if (report.ok && !errors.length) { timing(`compilé en ${report.ms} ms`); showProblem(""); return; }
    timing("dernier aperçu valide", true);
    showProblem(errors.join("\n") || report.diagnostics.join("\n"));
}

let problem = null;
function showProblem(log) {
    const match = /(?:^|\n)\/?([^\n:]+\.(?:typ|tex|md)):(\d+):/.exec(log) || FORMATS[doc.format].errorLine.exec(log);
    problem = match ? (match.length > 2 ? { path: match[1].replace(/^\.\//, ""), line: Number(match[2]) } : { path: main(), line: Number(match[1]) }) : null;
    $("problem").hidden = !log;
    $("problem-log").textContent = log;
    $("goto").hidden = !problem;
    if (problem) $("goto").textContent = `Aller à la ligne ${problem.line}`;
}

async function goToProblem() {
    if (problem.path !== doc.path && doc.files[problem.path]) await showFile(problem.path);
    editor.goToLine(problem.line);
}

/* Markdown : rendu dans un cadre isolé, qui reçoit le texte et les images */
let frameReady = false;
async function drawMarkdown() {
    if (!frameReady) return;
    const current = doc;
    const images = {};
    await Promise.all(Object.entries(current.files).map(async ([path, sha]) => {
        const type = IMAGE[path.split(".").pop().toLowerCase()];
        if (type && !path.startsWith("backups/")) images[path] = { sha, type, bytes: await readBytes(sha) };
    }));
    const source = (await buffer("main.md")).text;
    if (doc === current) $("markdown-view").contentWindow.postMessage({ type: "render", source, images }, "*");
}
addEventListener("message", (event) => {
    if (event.source !== $("markdown-view").contentWindow) return;
    if (event.data?.type === "ready") { frameReady = true; if (doc?.format === "markdown") run(drawMarkdown, false); }
    if (event.data?.type === "drawn" && doc?.format === "markdown" && mode === "live") timing(`à jour en ${Number(event.data.ms)} ms`);
});

/* LaTeX : compilation par GitHub sur une branche à part, sans publication */
function resetLatex() {
    clearTimeout(latexPoll);
    if ($("latex-pdf").src.startsWith("blob:")) URL.revokeObjectURL($("latex-pdf").src);
    $("latex-pdf").removeAttribute("src");
    $("latex-pdf").hidden = true;
    $("latex-card").hidden = false;
    latexMessage("Aperçu LaTeX à la demande", "Compile la version en cours sans la publier.");
    $("compile").disabled = $("compile-card").disabled = false;
    showProblem("");
}

function latexMessage(title, text) {
    $("latex-title").textContent = title;
    $("latex-text").textContent = text;
}

async function compileLatex() {
    const current = doc;
    const nonce = crypto.randomUUID();
    const state = await snapshot(current.id);
    const changes = [...current.buffers].filter(([, b]) => changed(b) || !b.sha)
        .map(([path, b]) => ({ path: prefix() + path, base64: encode(b.text) }));
    changes.push({ path: `${prefix()}doc.json`, base64: encode(JSON.stringify({ ...current.meta, format: "latex", engine: current.engine }, null, 2) + "\n") });
    changes.push({ path: "preview/request.json", base64: encode(JSON.stringify({ id: current.id, nonce }) + "\n") });
    await commitPreview(state, changes, `aperçu : ${current.id}`);
    $("compile").disabled = $("compile-card").disabled = true;
    const started = Date.now();
    latexMessage("Compilation en cours", "Le PDF s'affichera ici dès qu'il est prêt. Tu peux continuer à écrire.");
    const check = async () => {
        if (doc !== current) return;
        const after = await snapshot(current.id, "preview");
        const sha = after.all["preview/result.json"];
        const result = sha ? JSON.parse(await readBlob(sha)) : null;
        const seconds = Math.round((Date.now() - started) / 1000);
        if (result?.nonce === nonce) {
            $("compile").disabled = $("compile-card").disabled = false;
            if (!result.ok) {
                latexMessage("La compilation a échoué", "Le détail est sous le code.");
                showProblem(result.log);
                return timing("erreur", true);
            }
            showProblem("");
            const pdf = await readBytes(after.all[`preview/${current.id}.pdf`]);
            if ($("latex-pdf").src.startsWith("blob:")) URL.revokeObjectURL($("latex-pdf").src);
            $("latex-pdf").src = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
            $("latex-pdf").hidden = false;
            $("latex-card").hidden = true;
            return timing(`compilé en ${seconds} s`);
        }
        if (seconds > 600) {
            $("compile").disabled = $("compile-card").disabled = false;
            return latexMessage("Pas de réponse", "Vérifie l'onglet Actions du dépôt privé : le workflow preview.yml doit y être installé.");
        }
        timing(`compilation sur GitHub, ${seconds} s`);
        latexPoll = setTimeout(() => run(check, false), 5000);
    };
    latexPoll = setTimeout(() => run(check, false), 5000);
}

function drawPublished() {
    const view = $("published-view");
    const pdf = /^pdf\/[\w-]+\.pdf$/.test(doc.entry.pdf || "") ? doc.entry.pdf : null;
    const url = /^(note\.html\?id=[\w-]+|https:\/\/hackmd\.io\/.*)$/.test(doc.entry.url || "") ? doc.entry.url : null;
    const key = pdf || url || "rien";
    timing("version en ligne");
    if (view.dataset.key === key) return;
    view.dataset.key = key;
    if (pdf) {
        const frame = el("iframe");
        frame.title = "PDF publié";
        frame.src = `${pdf}?t=${Date.now()}`;
        view.replaceChildren(frame);
    } else if (url) {
        const link = el("a", "open-link", "Ouvrir la page publiée");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        view.replaceChildren(link);
    } else view.replaceChildren(el("p", "open-link", "Cette fiche n'est pas encore publiée."));
}

/* ---------- Enregistrement ---------- */

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function save() {
    const current = doc;
    const content = await buffer(main());
    if (!content.text.trim()) throw new Error("Le code est vide : rien n'a été enregistré.");
    const state = await snapshot(current.id);
    const switching = current.savedFormat && current.savedFormat !== current.format;
    // L'ancien fichier principal est remplacé : ses modifications éventuelles ne sont pas réécrites
    const edits = [...current.buffers].filter(([path, b]) => (changed(b) || (path === main() && !b.sha))
        && !(switching && path === mainFile(current.savedFormat)));
    for (const [path, b] of edits) {
        if ((state.files[path] || null) !== b.sha) {
            throw new Error(`${path} a changé sur GitHub depuis son ouverture. Copiez votre texte puis rouvrez la fiche.`);
        }
    }
    const changes = [];
    const time = stamp();
    const backup = (path) => changes.push({ path: `${prefix()}backups/${time}__${path.replaceAll("/", "~")}`, sha: state.files[path] });
    for (const [path, b] of edits) {
        changes.push({ path: prefix() + path, base64: encode(b.text) });
        if (state.files[path]) backup(path);
    }
    if (switching) {
        const old = mainFile(current.savedFormat);
        if (state.files[old]) {
            backup(old);
            changes.push({ path: prefix() + old, sha: null });
        }
    }
    const fiche = current.meta.fiche || (current.entry.draft ? current.entry.fiche : undefined);
    const meta = { ...current.meta, format: current.format, ...(current.format === "latex" ? { engine: current.engine } : {}), ...(fiche ? { fiche } : {}) };
    const metaText = JSON.stringify(meta, null, 2) + "\n";
    const previous = state.files["doc.json"] ? await readBlob(state.files["doc.json"]) : "";
    if (metaText !== previous) changes.push({ path: `${prefix()}doc.json`, base64: encode(metaText) });
    if (!changes.length) { say("Aucune modification à enregistrer."); return; }
    await commit(state, changes, `${current.id} : mise à jour (${current.format})`);

    await reload(current);
    say("Enregistré. La compilation démarre sur GitHub Actions.");
}

// Relit l'état du dépôt après une écriture, sans perdre les fichiers modifiés non enregistrés
async function reload(current, keep = false) {
    const after = await snapshot(current.id);
    tree = after.all;
    current.files = after.files;
    if (!keep) {
        current.buffers = new Map();
        current.meta = after.files["doc.json"] ? JSON.parse(await readBlob(after.files["doc.json"])) : {};
        current.savedFormat = after.files[main()] ? current.format : current.savedFormat;
        current.savedEngine = current.engine;
        const path = after.files[current.path] || current.path === main() ? current.path : main();
        await showFile(path);
    } else {
        for (const [path, b] of current.buffers) if (!changed(b)) current.buffers.delete(path);
        await showFile(current.path);
    }
    drawList();
    drawStatus();
    await showBuild(after);
}

/* ---------- Fichiers et versions ---------- */

async function attach(files) {
    const state = await snapshot(doc.id);
    const changes = [];
    for (const file of files) {
        if (file.size > MAX_UPLOAD) throw new Error(`${file.name} dépasse 10 Mo.`);
        if (RESERVED.test(file.name) || file.name.startsWith(".")) throw new Error(`${file.name} est un nom réservé.`);
        const folder = $("attach-folder").value.trim().replace(/^\/+|\/+$/g, "");
        if (folder && !/^[\w-]+(\/[\w-]+)*$/.test(folder)) throw new Error("Nom de dossier invalide.");
        const path = folder ? `${folder}/${file.name}` : file.name;
        doc.buffers.delete(path);
        changes.push({ path: prefix() + path, base64: toBase64(new Uint8Array(await file.arrayBuffer())) });
    }
    await commit(state, changes, `${doc.id} : pièces jointes`);
    await reload(doc, true);
    drawPanel("files");
    say(`${changes.length} fichier(s) ajouté(s).`);
}

async function newFile() {
    const path = $("file-name").value.trim();
    if (!/^([\w-]+\/)*[\w.-]+$/.test(path) || path.startsWith("backups/") || RESERVED.test(path) || !TEXT_FILE.test(path) || path.startsWith(".")) {
        throw new Error("Nom de fichier invalide (exemple : chapitres/chap2.typ).");
    }
    if (doc.files[path] || doc.buffers.has(path)) throw new Error(`${path} existe déjà.`);
    doc.buffers.set(path, { text: "", loaded: null, sha: null });
    $("file-name").value = "";
    closePanel();
    await showFile(path);
    drawStatus();
}

async function importFile(file) {
    const format = formatOfFile(file.name);
    if (!format) throw new Error("Seuls les fichiers .tex, .typ et .md peuvent être importés dans le code.");
    const text = await file.text();
    if (format !== doc.format) await changeFormat(format);
    else if (doc.path !== main()) await showFile(main());
    doc.buffers.get(main()).text = text;
    await showFile(main());
    drawStatus();
    closePanel();
}

async function restore(path) {
    const original = path.split("__")[1].replaceAll("~", "/");
    const text = await readBlob(doc.files[path]);
    const format = Object.keys(FORMATS).find((f) => original === mainFile(f));
    if (format && format !== doc.format) await changeFormat(format);
    const content = await buffer(original);
    content.text = text;
    closePanel();
    await showFile(original);
    drawStatus();
    say("Version chargée dans l'éditeur. Enregistre pour la publier.");
}

function closePanel() {
    $("panel").hidden = true;
    if (!doc) { $("editor").hidden = true; $("empty").hidden = false; }
}

function drawPanel(name) {
    $("panel").hidden = false;
    $("panel-title").textContent = { versions: "Versions", files: "Fichiers", new: "Nouvelle fiche" }[name];
    for (const part of ["versions", "files", "new"]) $(`panel-${part}`).hidden = part !== name;
    if (name === "versions") {
        const versions = Object.keys(doc.files).filter((p) => p.startsWith("backups/")).sort().reverse().slice(0, 40);
        $("version-list").replaceChildren(...versions.map((path) => {
            const [time, file] = path.slice("backups/".length).split("__");
            const date = new Date(time.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z/, "T$1:$2:$3.$4Z"));
            const row = el("li");
            const label = el("span");
            label.append(el("strong", "", Number.isNaN(date.getTime()) ? time : date.toLocaleString("fr-FR")), el("small", "", file.replaceAll("~", "/")));
            row.append(label, button("", "Restaurer", () => run(() => restore(path))));
            return row;
        }));
        if (!versions.length) $("version-list").replaceChildren(el("li", "", "Aucune version précédente."));
    }
    if (name === "files") {
        $("engine-label").hidden = doc.format !== "latex";
        $("file-sizes").replaceChildren(...Object.keys(doc.files).filter((p) => !p.startsWith("backups/") && p !== "doc.json" && p !== "build.json")
            .sort().map((p) => el("li", "", p)));
    }
    if (name === "new") {
        $("new-subject").replaceChildren(new Option("Nouvelle matière", ""),
            ...catalog.map((f) => new Option(f.title, f.id)));
        if (doc) $("new-subject").value = catalog.some((f) => f.id === doc.subject.key) ? doc.subject.key : "";
        newSubject();
    }
}

function newSubject() {
    $("new-placement").hidden = Boolean($("new-subject").value);
}

async function createFiche() {
    const id = $("new-id").value.trim();
    const title = $("new-title").value.trim();
    const parent = $("new-subject").value;
    const format = $("new-format").value;
    const used = subjects().flatMap((s) => [s.key, ...s.docs.map((d) => d.id)]);
    if (!ID.test(id) || used.includes(id)) throw new Error(`L'identifiant ${id} est invalide ou existe déjà.`);
    if (!confirmLoss()) return;
    // La fiche n'est écrite qu'au premier enregistrement, et publiée après une compilation réussie
    const fiche = parent ? { title, parent } : { title, semester: $("new-semester").value, category: $("new-category").value };
    const entry = { id, ...fiche, fiche, label: title, format, draft: true };
    drafts.unshift(entry);
    $("new-form").reset();
    closePanel();
    await openDoc(entry, subjects().find((s) => s.docs.some((d) => d.id === id)));
    say("Brouillon créé. Enregistre une source pour le conserver et le publier.");
}

/* ---------- État de compilation ---------- */

// Fichiers qui déclenchent une compilation (même règle que tools/build.py)
const inputs = (files) => Object.entries(files)
    .filter(([p]) => p !== "build.json" && !p.startsWith("backups/"))
    .sort(([a], [b]) => (a < b ? -1 : 1));

async function showBuild(state, attempt = 0) {
    clearTimeout(poll);
    const current = doc;
    const report = (text, error = false) => {
        $("build-state").textContent = text;
        $("build-state").classList.toggle("error", error);
    };
    if (!state.files["doc.json"]) return report("Aucune source enregistrée.");
    const status = state.files["build.json"] ? JSON.parse(await readBlob(state.files["build.json"])) : null;
    if (doc !== current) return;
    const fresh = status && JSON.stringify(Object.entries(status.files).sort(([a], [b]) => (a < b ? -1 : 1)))
        === JSON.stringify(inputs(state.files));
    if (fresh) {
        if (status.ok) {
            if (current.format === "markdown") current.entry.url = `note.html?id=${current.id}`;
            else current.entry.pdf = `pdf/${current.id}.pdf`;
            delete $("published-view").dataset.key;
            if (status.imported) return report("Source importée. La version en ligne sera remplacée à la prochaine modification.");
            return report(`Compilé le ${new Date(status.date).toLocaleString("fr-FR")}. La mise en ligne prend encore un instant.`);
        }
        report("La compilation a échoué sur GitHub. L'ancienne version reste en ligne.", true);
        return showProblem(status.log);
    }
    if (attempt >= 90) return report("Toujours en attente. Consulte l'onglet Actions du dépôt privé.", true);
    report("Compilation en attente ou en cours...");
    poll = setTimeout(() => run(async () => { const next = await snapshot(current.id); if (doc === current) await showBuild(next, attempt + 1); }, false), 10000);
}

/* ---------- Interface ---------- */

function say(text, error = false) {
    $("message").textContent = text;
    $("message").classList.toggle("error", error);
    $("message").hidden = !text;
    clearTimeout(say.timer);
    if (text && !error) say.timer = setTimeout(() => ($("message").hidden = true), 6000);
}

// Exécute une action, évite les doubles clics et affiche les erreurs
async function run(action, lock = true) {
    if (lock && busy) return;
    if (lock) { busy = true; say(""); document.body.classList.add("working"); }
    try {
        await action();
    } catch (error) {
        say(error.status === 401 ? "Jeton refusé ou expiré." : error.message, true);
    } finally {
        if (lock) { busy = false; document.body.classList.remove("working"); }
    }
}

async function connect(settings) {
    configure(settings);
    const repo = await api("");
    if (!repo.private) throw new Error("Le dépôt des sources est public. Passez-le en privé avant de continuer.");
    await loadCatalog();
    await refreshTree();
    $("login-screen").hidden = true;
    $("app").hidden = false;
    $("token").value = "";
    $("repo-name").textContent = `${settings.owner}/${settings.repo} (privé)`;
    $("markdown-view").src = "preview.html";
    drawList();
}

$("login").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() => connect({ owner: $("owner").value.trim(), repo: $("source-repo").value.trim(), token: $("token").value.trim() }));
});
$("logout").addEventListener("click", () => {
    if (!confirmLoss()) return;
    doc = null; // le jeton n'est gardé qu'en mémoire : recharger la page l'efface
    location.reload();
});
$("doc-search").addEventListener("input", drawList);
$("new-toggle").addEventListener("click", () => { $("editor").hidden = false; $("empty").hidden = true; drawPanel("new"); });
$("new-subject").addEventListener("change", newSubject);
$("new-form").addEventListener("submit", (event) => { event.preventDefault(); run(createFiche); });
document.querySelectorAll("[data-format]").forEach((b) => b.addEventListener("click", () => doc && run(() => changeFormat(b.dataset.format))));
document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; refreshPreview(0); }));
$("open-versions").addEventListener("click", () => doc && drawPanel("versions"));
$("open-files").addEventListener("click", () => doc && drawPanel("files"));
$("close-panel").addEventListener("click", closePanel);
$("save").addEventListener("click", () => doc && run(save));
$("compile").addEventListener("click", () => run(compileLatex));
$("compile-card").addEventListener("click", () => run(compileLatex));
$("goto").addEventListener("click", () => run(goToProblem));
$("zoom-in").addEventListener("click", () => typst.zoom(0.25));
$("zoom-out").addEventListener("click", () => typst.zoom(-0.25));
$("engine").addEventListener("change", () => { doc.engine = $("engine").value; drawStatus(); });
$("file-create").addEventListener("click", () => run(newFile));
for (const [input, action] of [["attach", attach], ["import", (files) => importFile(files[0])]]) {
    $(input).addEventListener("change", (event) => {
        const files = [...event.target.files];
        event.target.value = "";
        if (files.length) run(() => action(files));
    });
}
$("drop").addEventListener("dragover", (event) => event.preventDefault());
$("drop").addEventListener("drop", (event) => {
    event.preventDefault();
    if (event.dataTransfer.files.length) run(() => attach([...event.dataTransfer.files]));
});
document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "s" && doc) {
        event.preventDefault();
        run(save);
    }
    if (event.key === "Escape") closePanel();
});
window.addEventListener("beforeunload", (event) => { if (dirty()) event.preventDefault(); });

// Refuse d'être affichée dans une autre page ou pilotée par la page qui l'a ouverte
if (window.top !== window.self || window.opener) {
    document.body.replaceChildren("Ouvrez l'éditeur directement dans un nouvel onglet.");
}
