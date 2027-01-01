// Page publique d'une fiche Markdown : note.html?id=...
import { interactions, showNote } from "./markdown/view.js";

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id") || "";
const TEXT = {
    fr: { contents: "Sommaire", previous: "Précédent", next: "Suivant", slides: "Diaporama", close: "Quitter le diaporama", missing: "Fiche introuvable.", fields: { math: "Mathématiques", cs: "Informatique", phy: "Physique", gf: "Formation générale" }, language: "Langue" },
    en: { contents: "Contents", previous: "Previous", next: "Next", slides: "Slides", close: "Exit slides", missing: "Note not found.", fields: { math: "Mathematics", cs: "Computer science", phy: "Physics", gf: "General studies" }, language: "Language" },
};
let lang = "fr";
try { if (localStorage.getItem("studyhub-lang") === "en") lang = "en"; } catch { /* stockage indisponible */ }

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

let context = null; // { fiche, entry, previous, next }
let note = null;

async function json(path) {
    const response = await fetch(path, { cache: "no-cache" });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
}

function locate(catalog) {
    for (const fiche of catalog.fiches) {
        const items = fiche.items || [fiche];
        const index = items.findIndex((item) => item.id === id && item.url === `note.html?id=${id}`);
        if (index < 0) continue;
        const readable = (item) => item && (item.url || item.pdf) ? item : null;
        const shown = (list) => list.find((item) => !item.hidden && !item.draft);
        return { fiche, entry: items[index], previous: readable(shown(items.slice(0, index).reverse())), next: readable(shown(items.slice(index + 1))) };
    }
    return null;
}

function drawFrame() {
    const t = TEXT[lang];
    document.documentElement.lang = lang;
    document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
    $("toc-title").textContent = t.contents;
    $("slides").textContent = t.slides;
    if (!context) return;
    const { fiche, entry, previous, next } = context;
    const badges = [];
    const code = fiche.code || (/^(sm|sp|te|ti|fe|st)\d\w*$/.test(fiche.id) ? fiche.id.toUpperCase() : "");
    if (code) badges.push(el("span", "badge code", code));
    badges.push(el("span", "badge cat-" + fiche.category, t.fields[fiche.category] || fiche.category));
    badges.push(el("span", "sem s" + String(fiche.semester).replace(/\D/g, ""), fiche.semester));
    $("badges").replaceChildren(...badges);
    const title = fiche.items ? [entry.title, entry.subtitle].filter(Boolean).join(" · ") : fiche.title;
    $("title").textContent = title;
    document.title = `${title} | StudyHub`;
    const parent = $("parent");
    parent.textContent = fiche.items ? fiche.title : "";
    parent.href = fiche.page || "course.html?id=" + encodeURIComponent(fiche.id);
    $("siblings").replaceChildren(...[[previous, t.previous], [next, t.next]].filter(([item]) => item).map(([item, label]) => {
        const a = el("a", "sibling");
        a.href = item.url || item.pdf;
        a.append(el("small", "", label), el("span", "", [item.title, item.subtitle].filter(Boolean).join(" · ")));
        return a;
    }));
}

function drawToc() {
    $("toc-box").hidden = !note.toc.length;
    $("toc").replaceChildren(...note.toc.map((heading) => {
        const item = el("li", "l" + heading.level);
        const a = el("a", "", heading.text);
        a.href = "#" + heading.id;
        item.append(a);
        return item;
    }));
    $("tags").replaceChildren(...note.tags.map((tag) => el("span", "tag", tag)));
}

/* ---------- Diaporama : les séparateurs « --- » découpent les pages ---------- */
let slides = null, current = 0;
function showSlide(index) {
    current = Math.min(Math.max(index, 0), slides.length - 1);
    slides.forEach((nodes, i) => nodes.forEach((n) => n.classList?.toggle("off", i !== current)));
    $("slide-number").textContent = `${current + 1} / ${slides.length}`;
}
function toggleSlides() {
    const active = document.body.classList.toggle("presenting");
    $("slides").textContent = active ? TEXT[lang].close : TEXT[lang].slides;
    if (!active) { $("note").querySelectorAll(".off").forEach((n) => n.classList.remove("off")); return; }
    slides = [[]];
    for (const node of $("note").children) {
        if (node.tagName === "HR" && !node.classList.length) { node.classList.add("off"); slides.push([]); }
        else slides.at(-1).push(node);
    }
    slides = slides.filter((s) => s.length);
    showSlide(0);
}

async function start() {
    drawFrame();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) throw new Error("id");
    const [data, catalog] = await Promise.all([json(`notes/${id}.json`), json("data/catalog.json")]);
    note = data;
    context = locate(catalog);
    drawFrame();
    if (!context) $("title").textContent = note.title || id;
    drawToc();
    await showNote($("note"), note);
    $("slides").hidden = !$("note").querySelector(":scope > hr:not([class])");
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
}

interactions(document.body);
document.querySelectorAll("[data-lang]").forEach((button) => button.addEventListener("click", () => {
    lang = button.dataset.lang;
    try { localStorage.setItem("studyhub-lang", lang); } catch { /* stockage indisponible */ }
    drawFrame();
}));
$("slides").addEventListener("click", toggleSlides);
$("slide-previous").addEventListener("click", () => showSlide(current - 1));
$("slide-next").addEventListener("click", () => showSlide(current + 1));
addEventListener("keydown", (event) => {
    if (!document.body.classList.contains("presenting")) return;
    if (["ArrowRight", "PageDown", " "].includes(event.key)) { event.preventDefault(); showSlide(current + 1); }
    if (["ArrowLeft", "PageUp"].includes(event.key)) { event.preventDefault(); showSlide(current - 1); }
    if (event.key === "Escape") toggleSlides();
});
start().catch(() => { $("title").textContent = TEXT[lang].missing; });
