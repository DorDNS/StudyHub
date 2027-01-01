// Éditeur des sources. Écrit uniquement dans le dépôt privé ; la publication est faite par GitHub Actions.
import { api, commit, commitPreview, configure, encode, readBlob, readBytes, snapshot, toBase64 } from "./github.js";
import { FORMATS, formatOfFile, mainFile } from "./formats.js";
import { createEditor } from "./code-editor.js";
import { createTypstPreview } from "./typst-preview.js";
import { FOLDER, KINDS, setupCreation } from "./create.js";
import { setupSettings } from "./settings.js";
import { arrange, arrangeDocs, byDefault } from "./order.js";

const TEXT_FILE = /\.(tex|typ|md|sty|cls|bib|txt|csv|json|ya?ml|toml|xml|tikz|bst)$/i;
const IMAGE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
const MAX_UPLOAD = 10 * 1024 * 1024;
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED = /^(main\.(tex|typ|md)|doc\.json|build\.json)$/i;
const LABELS = KINDS;
// Cours en ligne : une adresse https, hors anciennes notes HackMD
const isLink = (e) => /^https:\/\//.test(e.url || "") && !e.url.includes("hackmd");
const EXT = { typst: ".typ", latex: ".tex", markdown: ".md" };

const $ = (id) => document.getElementById(id);
const editor = createEditor($("code"), () => run(() => save()), () => edited());
const typst = createTypstPreview($("typst-view"), typstReport);

let catalog = [];
let drafts = [];      // fiches du dépôt privé pas encore dans le catalogue
let tree = {};        // chemin complet -> sha
let manual = {};      // organisation choisie à la main (ordres et documents masqués) : docs/order.json
let sorting = null;   // pendant « Organiser le site » : copie modifiable
const unfolded = new Set(); // modules dépliés pendant ce mode
const ORDER = "docs/order.json";
let doc = null;       // fiche ouverte
let poll = null, latexPoll = null, timer = null;
let busy = false;
let mode = "live";    // aperçu en direct ou version publiée
const open = new Set();
const closedFolders = new Set();
let target = "";      // dossier sélectionné : destination des nouveaux fichiers
let naming = null;    // saisie en cours : "file" ou "folder"

/* ---------- Liste des fiches ---------- */

const codeOf = (f) => f.code || (/^(sm|sp|te|ti|fe|st)\d\w*$/.test(f.id) ? f.id.toUpperCase() : "");

async function loadCatalog() {
    const response = await fetch("data/catalog.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Impossible de lire le catalogue du site.");
    catalog = (await response.json()).fiches;
}

async function readOrder(state) {
    if (!state.all[ORDER]) return {};
    try {
        const data = JSON.parse(await readBlob(state.all[ORDER]));
        return Object.fromEntries(Object.entries(data).filter(([key, value]) =>
            (key === "documents" ? value && typeof value === "object" && !Array.isArray(value) : Array.isArray(value))));
    } catch {
        return {};
    }
}

async function refreshTree() {
    const state = await snapshot("_");
    tree = state.all;
    manual = await readOrder(state);
    const known = new Set(catalog.flatMap((f) => (f.items || [f]).map((e) => e.id)));
    drafts = await Promise.all(state.docs.filter((d) => ID.test(d.id) && !known.has(d.id))
        .map(async (d) => {
            const meta = JSON.parse(await readBlob(d.sha));
            return { id: d.id, ...meta.fiche, fiche: meta.fiche, format: meta.format, button: meta.button, url: meta.url, draft: true, pending: !meta.draft };
        }));
    return state;
}

// Matières : celles du catalogue, plus les brouillons rattachés ou isolés
function subjects() {
    const list = catalog.map((f) => ({
        key: f.id, name: f.title, code: codeOf(f), semester: f.semester, fiche: f,
        docs: (f.items || [f]).map((e) => ({ ...e, label: e.button || (e === f ? LABELS[e.kind] || "Fiche" : [e.title, e.subtitle].filter(Boolean).join(" · ")) })),
    }));
    // Documents pas encore publiés, rangés dans leur module (existant ou nouveau)
    for (const draft of drafts) {
        const key = draft.parent || draft.id;
        let subject = list.find((s) => s.key === key);
        if (!subject) {
            subject = { key, name: draft.title || key, code: draft.code || "", semester: draft.semester || "S9",
                fiche: { id: key, category: draft.category }, docs: [] };
            list.push(subject);
        }
        subject.docs.push({ ...draft, label: draft.button || draft.label || draft.title || draft.id });
    }
    const chosen = sorting || manual;
    for (const subject of list) subject.docs = arrangeDocs(subject.docs, chosen.documents?.[subject.key]);
    return arrange(list, chosen);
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

const isHidden = (id) => Boolean((sorting || manual).hidden?.includes(id));

// Boutons monter et descendre d'une ligne du mode « Organiser le site »
function arrows(name, key, index, length, action) {
    return [[-1, "\u2191", "Monter"], [1, "\u2193", "Descendre"]].map(([step, text, label]) => {
        const control = button("move", text, () => { action(step); refocus(step, key); });
        control.setAttribute("aria-label", `${label} ${name}`);
        control.dataset.move = `${step}:${key}`;
        control.disabled = index + step < 0 || index + step >= length;
        return control;
    });
}

function refocus(step, key) {
    const find = (s) => $("doc-list").querySelector(`[data-move="${s}:${CSS.escape(key)}"]:not(:disabled)`);
    (find(step) || find(-step))?.focus();
}

const swap = (list, index, step) => { [list[index], list[index + step]] = [list[index + step], list[index]]; return list; };

function toggleHidden(id) {
    const hidden = new Set(sorting.hidden || []);
    if (!hidden.delete(id)) hidden.add(id);
    if (hidden.size) sorting.hidden = [...hidden].sort();
    else delete sorting.hidden;
    drawList();
    $("doc-list").querySelector(`[data-hide="${CSS.escape(id)}"]`)?.focus();
}

function documentRows(subject) {
    const rows = el("div", "documents");
    subject.docs.forEach((entry, index) => {
        const row = el("div", "order-row");
        row.classList.toggle("is-hidden", isHidden(entry.id));
        const name = el("span", "name", entry.label);
        if (isHidden(entry.id)) name.append(el("small", "", " masqué"));
        const hide = button("hide", isHidden(entry.id) ? "Afficher" : "Masquer", () => toggleHidden(entry.id));
        hide.setAttribute("aria-label", `${hide.textContent} ${entry.label}`);
        hide.dataset.hide = entry.id;
        row.append(name, hide, ...arrows(entry.label, `doc:${entry.id}`, index, subject.docs.length, (step) => {
            sorting.documents = { ...sorting.documents, [subject.key]: swap(subject.docs.map((d) => d.id), index, step) };
            drawList();
        }));
        rows.append(row);
    });
    return rows;
}

// Mode « Organiser le site » : les modules (dépliables vers leurs documents), à déplacer ou masquer
function drawSorting() {
    const list = subjects();
    const nodes = [];
    let semester = "";
    for (const subject of list) {
        const group = list.filter((s) => s.semester === subject.semester);
        const index = group.indexOf(subject);
        if (subject.semester !== semester) {
            semester = subject.semester;
            const head = el("div", "order-head");
            head.append(el("h2", "semester s" + semester.replace(/\D/g, ""), semester));
            if (sorting[semester]) {
                const current = semester;
                head.append(button("reset", "Ordre par défaut", () => { delete sorting[current]; drawList(); }));
            }
            nodes.push(head);
        }
        const row = el("div", "order-row");
        const expanded = unfolded.has(subject.key);
        const title = subject.code ? `${subject.code} · ${subject.name}` : subject.name;
        const toggle = button("unfold", "", () => {
            if (!unfolded.delete(subject.key)) unfolded.add(subject.key);
            drawList();
            $("doc-list").querySelector(`[data-unfold="${CSS.escape(subject.key)}"]`)?.focus();
        });
        toggle.dataset.unfold = subject.key;
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.append(el("span", "sign", expanded ? "-" : "+"), el("span", "name", title));
        row.classList.toggle("is-hidden", subject.docs.every((d) => isHidden(d.id)));
        row.append(toggle, ...arrows(subject.name, subject.key, index, group.length, (step) => move(group, index, step)));
        nodes.push(row);
        if (expanded) nodes.push(documentRows(subject));
    }
    $("doc-list").replaceChildren(...nodes);
}

function move(group, index, step) {
    const keys = swap(group.map((s) => s.key), index, step);
    // revenir à l'ordre par défaut à la main retire le semestre du fichier
    const usual = [...group].sort(byDefault).map((s) => s.key);
    if (keys.join() === usual.join()) delete sorting[group[0].semester];
    else sorting[group[0].semester] = keys;
    drawList();
}

function sortMode(on) {
    sorting = on ? structuredClone(manual) : null;
    unfolded.clear();
    if (on && doc) unfolded.add(doc.subject.key);
    $("order-bar").hidden = !on;
    for (const id of ["order-start", "new-toggle", "doc-search"]) $(id).hidden = on;
    drawList();
}

async function saveOrder() {
    const chosen = sorting;
    if (JSON.stringify(chosen) === JSON.stringify(manual)) return sortMode(false);
    const state = await snapshot("_");
    // un fichier vide plutôt que supprimé : sa modification relance la publication
    await commit(state, [{ path: ORDER, base64: encode(JSON.stringify(chosen, null, 2) + "\n") }], "organisation du site");
    manual = chosen;
    sortMode(false);
    say("Organisation enregistrée. Le site se met à jour dans quelques minutes.");
}

function drawList() {
    if (sorting) return drawSorting();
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
                el("small", "", isHidden(entry.id) ? "masqué" : entry.draft ? (entry.pending ? "en attente" : "brouillon") : format ? EXT[format] : entry.url?.includes("hackmd") ? "HackMD" : isLink(entry) ? "lien" : "PDF"));
            group.append(item);
        }
        group.append(button("add-doc", "+ Ajouter un document", () => creation.open(subject)));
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
    const state = await snapshot(entry.id);
    tree = state.all;
    const meta = state.files["doc.json"] ? JSON.parse(await readBlob(state.files["doc.json"])) : {};
    // un cours en ligne n'a pas de code : seuls ses réglages s'ouvrent, l'éditeur ne change pas
    if (meta.format === "link" || (!state.files["doc.json"] && isLink(entry))) return showSettings(entry, subject, meta, true);
    if (!confirmLoss()) return;
    clearTimeout(poll);
    clearTimeout(latexPoll);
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
    target = "";
    naming = null;
    closedFolders.clear();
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

const allPaths = () => [...new Set([main(), ...Object.keys(doc.files), ...doc.buffers.keys()])]
    .filter((p) => p !== "doc.json" && p !== "build.json" && !p.startsWith("backups/"));

function visibleFiles() {
    return allPaths().filter((p) => !p.endsWith(".gitkeep")
        && !(formatOfFile(p) && p === mainFile(formatOfFile(p)) && p !== main())
        && (doc.files[p] || p === main() || doc.buffers.get(p)?.loaded === null));
}

function folderNames() {
    const names = new Set();
    for (const path of allPaths()) {
        const parts = path.split("/").slice(0, -1);
        parts.forEach((_, i) => names.add(parts.slice(0, i + 1).join("/") + "/"));
    }
    return [...names].sort((a, b) => a.localeCompare(b, "fr", { numeric: true }));
}

function fileRow(path, depth) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const content = doc.buffers.get(path);
    const row = el("div", "row" + (depth ? " nested" : ""));
    const item = button("file", content && changed(content) ? `${name} *` : name, () => {
        if (TEXT_FILE.test(path)) run(() => showFile(path));
        else if (IMAGE[name.split(".").pop().toLowerCase()]) run(() => showImage(path));
        else say(`${name} est un fichier binaire : il sert à la compilation mais ne s'édite pas ici.`);
    });
    item.title = path;
    item.setAttribute("aria-current", String(path === doc.path));
    row.append(item);
    if (path !== main() && doc.files[path]) {
        const remove = button("remove", "x", () => run(() => removeFile(path)));
        remove.setAttribute("aria-label", `Supprimer ${path}`);
        remove.title = "Supprimer";
        row.append(remove);
    }
    return row;
}

function drawFiles() {
    const files = visibleFiles().sort((a, b) => (a === main() ? -1 : b === main() ? 1 : a.localeCompare(b, "fr", { numeric: true })));
    const inFolder = (folder) => files.filter((p) => p.slice(0, p.lastIndexOf("/") + 1) === folder);
    const nodes = inFolder("").map((p) => fileRow(p, 0));
    for (const folder of folderNames()) {
        const closed = closedFolders.has(folder);
        const head = button("folder", `${closed ? "+" : "-"} ${folder}`, () => {
            // un clic sélectionne le dossier ; un second clic le replie
            if (target !== folder) { target = folder; closedFolders.delete(folder); }
            else if (closed) closedFolders.delete(folder);
            else { closedFolders.add(folder); target = ""; }
            drawFiles();
        });
        head.dataset.folder = folder;
        head.setAttribute("aria-pressed", String(target === folder));
        nodes.push(head);
        if (closed) continue;
        const paths = inFolder(folder);
        nodes.push(...paths.map((p) => fileRow(p, 1)));
        if (!paths.length) nodes.push(el("p", "nothing", "Dossier vide"));
    }
    $("file-list").replaceChildren(...nodes);
    $("target").textContent = target ? `Ajout dans ${target}` : "Ajout à la racine (images : dans images/)";
    $("name-form").hidden = !naming;
    document.querySelectorAll("[data-format]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.format === doc.format)));
    $("engine").hidden = doc.format !== "latex";
    const switching = doc.savedFormat && doc.savedFormat !== doc.format;
    $("switch-warning").hidden = !switching;
    $("switch-warning").textContent = switching
        ? `Changement de format : ${main()} remplacera ${mainFile(doc.savedFormat)} à l'enregistrement. L'ancienne version sera gardée dans les versions.`
        : "";
}

function drawStatus() {
    $("saved").textContent = dirty() ? "Non enregistré" : doc.savedFormat ? "Enregistré" : "Nouveau";
    const draft = Boolean(doc.meta.draft);
    $("publish").hidden = !draft;
    $("save").textContent = draft ? "Enregistrer le brouillon" : "Enregistrer et publier";
    $("save").classList.toggle("primary", !draft);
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

async function save(publish = false) {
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
    if (publish) delete meta.draft;
    const metaText = JSON.stringify(meta, null, 2) + "\n";
    const previous = state.files["doc.json"] ? await readBlob(state.files["doc.json"]) : "";
    if (metaText !== previous) changes.push({ path: `${prefix()}doc.json`, base64: encode(metaText) });
    if (!changes.length) { say("Aucune modification à enregistrer."); return; }
    await commit(state, changes, `${current.id} : mise à jour (${current.format})`);

    await reload(current);
    await refreshTree();
    drawList();
    say(current.meta.draft ? "Brouillon enregistré. Rien n'est publié." : "Enregistré. La compilation démarre sur GitHub Actions.");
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

// Nom de fichier sûr : les accents et les espaces sont remplacés
const safeName = (name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.-]+/g, "-").replace(/^[.-]+/, "");

async function attach(files, folder = target) {
    const state = await snapshot(doc.id);
    const changes = [];
    let last = "";
    for (const file of files) {
        if (file.size > MAX_UPLOAD) throw new Error(`${file.name} dépasse 10 Mo.`);
        const name = safeName(file.name);
        if (!name || RESERVED.test(name)) throw new Error(`${file.name} est un nom réservé.`);
        const inside = folder || (IMAGE[name.split(".").pop().toLowerCase()] ? "images/" : "");
        last = inside + name;
        doc.buffers.delete(last);
        changes.push({ path: prefix() + last, base64: toBase64(new Uint8Array(await file.arrayBuffer())) });
    }
    await commit(state, changes, `${doc.id} : fichiers ajoutés`);
    await reload(doc, true);
    say(`${changes.length} fichier(s) ajouté(s).`);
    if (changes.length === 1 && IMAGE[last.split(".").pop().toLowerCase()]) await showImage(last);
}

async function removeFile(path) {
    if (!confirm(`Supprimer ${path} ? L'historique Git en garde une copie.`)) return;
    const state = await snapshot(doc.id);
    const changes = [{ path: prefix() + path, sha: null }];
    // le dossier reste visible même vide
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    if (folder && !Object.keys(state.files).some((p) => p !== path && p.startsWith(folder))) {
        changes.push({ path: `${prefix()}${folder}.gitkeep`, base64: "" });
    }
    await commit(state, changes, `${doc.id} : ${path} supprimé`);
    doc.buffers.delete(path);
    if (doc.path === path) doc.path = main();
    closePanel();
    await reload(doc, true);
}

async function createEntry() {
    let name = $("file-name").value.trim().replace(/^\/+|\/+$/g, "");
    if (naming === "folder") {
        const path = target + name;
        if (!FOLDER.test(path) || path.startsWith("backups")) throw new Error("Nom de dossier invalide (lettres sans accent, chiffres, - et _).");
        if (folderNames().includes(path + "/")) throw new Error(`${path}/ existe déjà.`);
        const state = await snapshot(doc.id);
        await commit(state, [{ path: `${prefix()}${path}/.gitkeep`, base64: "" }], `${doc.id} : dossier ${path}`);
        naming = null;
        target = path + "/";
        await reload(doc, true);
        return;
    }
    if (!name.includes(".")) name += "." + FORMATS[doc.format].ext;
    const path = target + name;
    if (!/^([\w-]+\/)*[\w-][\w.-]*$/.test(path) || path.startsWith("backups/") || RESERVED.test(path) || !TEXT_FILE.test(path)) {
        throw new Error("Nom de fichier invalide (exemple : chap2.typ).");
    }
    if (doc.files[path] || doc.buffers.has(path)) throw new Error(`${path} existe déjà.`);
    doc.buffers.set(path, { text: "", loaded: null, sha: null });
    naming = null;
    await showFile(path);
    drawStatus();
}

function ask(kind) {
    naming = kind;
    $("file-name").value = "";
    $("file-name").placeholder = kind === "folder" ? "nom du dossier" : `chap2.${FORMATS[doc.format].ext}`;
    drawFiles();
    $("file-name").focus();
}

// Code à coller pour afficher une image, relatif au fichier ouvert
function imageCode(path) {
    const from = doc.path.split("/").slice(0, -1);
    const to = path.split("/");
    while (from.length && from[0] === to[0]) { from.shift(); to.shift(); }
    const relative = "../".repeat(from.length) + to.join("/");
    return { typst: `#image("${relative}", width: 80%)`, latex: `\\includegraphics[width=0.8\\linewidth]{${path}}`,
        markdown: `![](${path})` }[doc.format];
}

async function showImage(path) {
    const type = IMAGE[path.split(".").pop().toLowerCase()];
    const url = URL.createObjectURL(new Blob([await readBytes(doc.files[path])], { type }));
    drawPanel("image");
    $("panel-title").textContent = path;
    const view = $("image-view");
    if (view.src.startsWith("blob:")) URL.revokeObjectURL(view.src);
    view.src = url;
    $("image-code").textContent = imageCode(path);
    $("image-remove").onclick = () => run(() => removeFile(path));
}

function insertImage() {
    editor.insert($("image-code").textContent + "\n");
    closePanel();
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
    $("panel-title").textContent = name === "versions" ? "Versions" : "Image";
    for (const part of ["versions", "image"]) $(`panel-${part}`).hidden = part !== name;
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
}

/* ---------- Réglages : nom du bouton, adresse d'un cours en ligne ---------- */

function showSettings(entry, subject, meta, link) {
    settings.open({ entry, meta, link, id: entry.id, title: `${subject.name} · ${entry.label}`,
        placeholder: LABELS[entry.kind] || "Fiche" });
}

async function saveSettings({ entry, id, link, button, url, publish }) {
    const state = await snapshot(id);
    const previous = state.files["doc.json"] ? JSON.parse(await readBlob(state.files["doc.json"])) : null;
    if (!previous && !link) throw new Error("Enregistre d'abord le code de ce document.");
    const meta = { ...(previous || { format: "link", fiche: { kind: "online" } }), button, ...(link ? { url } : {}) };
    if (link && publish) delete meta.draft;
    await commit(state, [{ path: `docs/${id}/doc.json`, base64: encode(JSON.stringify(meta, null, 2) + "\n") }], `${id} : réglages`);
    settings.close();
    Object.assign(entry, { button }, link ? { url } : {});
    const listed = catalog.flatMap((f) => f.items || [f]).find((e) => e.id === id);
    if (listed) Object.assign(listed, { button }, link ? { url } : {});
    await refreshTree();
    if (doc?.id === id) {
        doc.meta = meta;
        const after = await snapshot(id);
        doc.files = after.files;
        drawStatus();
        await showBuild(after);
    }
    drawList();
    say(meta.draft ? "Enregistré. Rien n'est publié tant que le document est en brouillon." : "Enregistré. Le site se met à jour dans quelques minutes.");
}

const settings = setupSettings({ submit: (data) => run(() => saveSettings(data)) });

/* ---------- Nouveau document ---------- */

async function createFiche({ id, fiche, format, folders, subject, button, url }) {
    const link = format === "link";
    if (!link && !confirmLoss()) return;
    const state = await snapshot(id);
    if (Object.keys(state.files).length) throw new Error(`Le dossier docs/${id} existe déjà.`);
    const template = format === "typst" ? `#set page(paper: "a4")\n\n= ${fiche.title.replace(/[\\#$*_`<@\[\]]/g, "\\$&")}\n\n`
        : link ? "" : FORMATS[format].template;
    const meta = { format, draft: true, fiche, ...(button ? { button } : {}), ...(link ? { url } : {}),
        ...(format === "latex" ? { engine: "pdflatex" } : {}) };
    const changes = [
        { path: `docs/${id}/doc.json`, base64: encode(JSON.stringify(meta, null, 2) + "\n") },
        ...(link ? [] : [{ path: `docs/${id}/${mainFile(format)}`, base64: encode(template) }]),
        ...folders.map((folder) => ({ path: `docs/${id}/${folder}/.gitkeep`, base64: "" })),
    ];
    await commit(state, changes, `${id} : nouveau brouillon`);
    creation.close();
    if (!link) doc = null;
    await refreshTree();
    const key = subject?.key || id;
    const module = subjects().find((s) => s.key === key);
    open.add(key);
    await openDoc(module.docs.find((d) => d.id === id), module);
    say("Brouillon créé. Il reste privé tant que tu ne cliques pas sur Publier.");
}

const creation = setupCreation({
    subjects,
    submit: (plan) => run(() => createFiche(plan)),
    fail: (message) => { $("new-error").textContent = message; },
});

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
    if (current.meta.draft) return report("Brouillon : non publié. Clique sur Publier quand il est prêt.");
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
$("order-start").addEventListener("click", () => { $("doc-search").value = ""; sortMode(true); });
$("order-cancel").addEventListener("click", () => sortMode(false));
$("order-save").addEventListener("click", () => run(saveOrder));
$("new-toggle").addEventListener("click", () => creation.open(doc?.subject));
document.querySelectorAll("[data-format]").forEach((b) => b.addEventListener("click", () => doc && run(() => changeFormat(b.dataset.format))));
document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; refreshPreview(0); }));
$("open-versions").addEventListener("click", () => doc && drawPanel("versions"));
$("close-panel").addEventListener("click", closePanel);
$("open-settings").addEventListener("click", () => doc && showSettings(subjects().find((s) => s.key === doc.subject.key)?.docs.find((d) => d.id === doc.id) || doc.entry, doc.subject, doc.meta, false));
$("save").addEventListener("click", () => doc && run(() => save()));
$("publish").addEventListener("click", () => doc && run(() => save(true)));
$("compile").addEventListener("click", () => run(compileLatex));
$("compile-card").addEventListener("click", () => run(compileLatex));
$("goto").addEventListener("click", () => run(goToProblem));
$("zoom-in").addEventListener("click", () => typst.zoom(0.25));
$("zoom-out").addEventListener("click", () => typst.zoom(-0.25));
$("engine").addEventListener("change", () => { doc.engine = $("engine").value; drawStatus(); });
$("add-file").addEventListener("click", () => doc && ask("file"));
$("add-folder").addEventListener("click", () => doc && ask("folder"));
$("name-form").addEventListener("submit", (event) => { event.preventDefault(); run(createEntry); });
$("file-name").addEventListener("keydown", (event) => { if (event.key === "Escape") { naming = null; drawFiles(); } });
$("image-insert").addEventListener("click", insertImage);
for (const [input, action] of [["attach", (files) => attach(files)], ["import", (files) => importFile(files[0])]]) {
    $(input).addEventListener("change", (event) => {
        const files = [...event.target.files];
        event.target.value = "";
        if (files.length && doc) run(() => action(files));
    });
}
$("files").addEventListener("dragover", (event) => { event.preventDefault(); $("files").classList.add("over"); });
$("files").addEventListener("dragleave", () => $("files").classList.remove("over"));
$("files").addEventListener("drop", (event) => {
    event.preventDefault();
    $("files").classList.remove("over");
    const folder = event.target.closest("[data-folder]")?.dataset.folder;
    if (event.dataTransfer.files.length && doc) run(() => attach([...event.dataTransfer.files], folder || target));
});
document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "s" && doc) {
        event.preventDefault();
        run(() => save());
    }
    if (event.key === "Escape") closePanel();
});
window.addEventListener("beforeunload", (event) => { if (dirty()) event.preventDefault(); });

// Refuse d'être affichée dans une autre page ou pilotée par la page qui l'a ouverte
if (window.top !== window.self || window.opener) {
    document.body.replaceChildren("Ouvrez l'éditeur directement dans un nouvel onglet.");
}
