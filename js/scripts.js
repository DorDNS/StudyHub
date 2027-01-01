// Construit les pages à partir de data/catalog.json (français par défaut, anglais en option)
const TEXT = {
    fr: {
        intro: "Mes fiches méthodes, formulaires et polycopiés, rédigés pendant mes études à l’EFREI Paris.",
        search: "Rechercher un module ou un code", none: "Aucun module ne correspond à cette recherche.",
        all: "Tout", language: "Langue", photo: "Personnage soudé à partir de composants électroniques, assis à un bureau",
        missing: "Module introuvable", error: "Le contenu n’a pas pu être chargé. Rechargez la page.",
        chapters: "Voir les chapitres", modules: "Voir les modules", chapter: "Chapitre", module: "Module",
        fields: { math: "Mathématiques", cs: "Informatique", phy: "Physique", gf: "Formation générale" },
        kinds: { methods: "Fiche Méthodes", formulas: "Formulaire", handout: "Polycopié", recap: "Récap",
            revision: "Fiche de Révisions", notes: "Notes", online: "Cours en ligne", sheet: "Fiche" },
    },
    en: {
        intro: "My method sheets, formula sheets and course handouts, written during my studies at EFREI Paris.",
        search: "Search a module or a code", none: "No module matches this search.",
        all: "All", language: "Language", photo: "Figure soldered from electronic components, sitting at a desk",
        missing: "Module not found", error: "The content could not be loaded. Please reload the page.",
        chapters: "View chapters", modules: "View modules", chapter: "Chapter", module: "Module",
        fields: { math: "Mathematics", cs: "Computer science", phy: "Physics", gf: "General studies" },
        kinds: { methods: "Method Sheet", formulas: "Formula Sheet", handout: "Course Handout", recap: "Recap",
            revision: "Revision Sheet", notes: "Notes", online: "Online Course", sheet: "Sheet" },
    },
};

let lang = "fr";
try { if (localStorage.getItem("studyhub-lang") === "en") lang = "en"; } catch { /* stockage indisponible */ }

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

// Seuls les PDF locaux, les pages du site et les liens https sont acceptés
function safeHref(href) {
    if (/^https:\/\//.test(href || "")) return href;
    return /^(pdf\/)?[\w-]+\.(pdf|html)(\?id=[\w-]+)?$/.test(href || "") ? href : null;
}

function link(href, className, text) {
    const node = el("a", className, text);
    node.href = href;
    if (!/\.html(\?|$)/.test(href)) {
        node.target = "_blank";
        node.rel = "noopener noreferrer";
    }
    return node;
}

const normalize = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const semesterClass = (semester) => "s" + String(semester || "").replace(/\D/g, "");
const codeOf = (fiche) => fiche.code || (/^(sm|sp|te|ti|fe|st)\d\w*$/.test(fiche.id) ? fiche.id.toUpperCase() : "");
const published = (fiche) => (fiche.items || []).filter((item) => !item.draft && !item.hidden);
// Un module dont tous les documents sont masqués disparaît du site
const visible = (fiche) => !fiche.draft && (fiche.items?.length ? published(fiche).length > 0 : !fiche.hidden);
const coursePage = (fiche) => fiche.page || "course.html?id=" + encodeURIComponent(fiche.id);

function docLabel(entry) {
    const t = TEXT[lang];
    if (entry.button) return entry.button; // nom choisi dans l'éditeur, identique dans les deux langues
    if (t.kinds[entry.kind]) return t.kinds[entry.kind];
    if (entry.items) return t.kinds.sheet;
    return entry.title;
}

function badges(fiche) {
    const box = el("div", "badges");
    if (codeOf(fiche)) box.append(el("span", "badge code", codeOf(fiche)));
    box.append(el("span", "badge cat-" + fiche.category, TEXT[lang].fields[fiche.category] || fiche.category));
    return box;
}

function moduleCard(fiche) {
    const node = el("li", "module");
    const docs = el("div", "docs");
    if (fiche.list) {
        docs.append(link(coursePage(fiche), "", TEXT[lang][fiche.list]));
    } else {
        for (const entry of fiche.items ? published(fiche) : [fiche]) {
            const href = safeHref(entry.pdf || entry.url);
            if (!href) continue;
            const kind = entry.kind || (entry === fiche ? (entry.url ? "online" : "sheet") : "");
            docs.append(link(href, "", docLabel({ ...entry, kind, items: undefined })));
        }
    }
    node.append(badges(fiche), el("h3", "", fiche.title), docs);
    return node;
}

function drawHome(fiches, state) {
    const t = TEXT[lang];
    const query = normalize(state.query.trim());
    const all = [...new Set(fiches.map((f) => f.semester))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const bands = ["", ...all].map((semester) => {
        const button = el("button", semester ? semesterClass(semester) : "s0");
        button.type = "button";
        button.setAttribute("aria-pressed", String(state.semester === semester));
        button.append(el("span", "bar"), el("span", "", semester || t.all));
        button.addEventListener("click", () => {
            state.semester = semester;
            drawHome(fiches, state);
            document.querySelector("#bands [aria-pressed=true]").focus();
        });
        return button;
    });
    document.getElementById("bands").replaceChildren(...bands);

    const matches = (f) => !query || normalize([f.title, codeOf(f), t.fields[f.category],
        ...published(f).map((i) => i.title + " " + (i.subtitle || ""))].join(" ")).includes(query);
    const groups = all.filter((semester) => !state.semester || semester === state.semester).map((semester) => {
        const list = fiches.filter((f) => f.semester === semester && matches(f));
        if (!list.length) return null;
        const section = el("section", "semester " + semesterClass(semester));
        const head = el("div");
        const bar = el("span");
        bar.setAttribute("aria-hidden", "true");
        head.append(el("h2", "", semester), bar);
        const ul = el("ul", "modules");
        ul.append(...list.map(moduleCard));
        section.append(head, ul);
        return section;
    }).filter(Boolean);
    document.getElementById("catalog").replaceChildren(...groups);
    document.getElementById("empty").hidden = groups.length > 0;
}

function drawCourse(fiches, root) {
    const t = TEXT[lang];
    const id = root.dataset.course || new URLSearchParams(location.search).get("id");
    const course = fiches.find((f) => f.id === id);
    const title = course ? course.title : t.missing;
    document.title = title + " | StudyHub";
    const head = el("div", "course-head");
    if (course) {
        const box = badges(course);
        box.append(el("span", "sem " + semesterClass(course.semester), course.semester));
        head.append(box);
    }
    head.append(el("h1", "", title));
    const rows = el("ul", "rows");
    // le numéro suit la place dans le module : masquer un document ne renumérote pas les suivants
    (course?.items || []).filter((item) => !item.draft).forEach((item, index) => {
        if (item.hidden) return;
        const href = safeHref(item.pdf || item.url || item.page);
        if (!href) return;
        const label = course.list === "chapters" ? `${t.chapter} ${index + 1}`
            : course.list === "modules" ? `${t.module} ${index + 1}` : "";
        const anchor = link(href, "");
        if (label) anchor.append(el("span", "num", label));
        anchor.append(el("span", "name", item.button || (label ? item.subtitle || item.title : t.kinds[item.kind] || item.title)));
        const li = el("li");
        li.append(anchor);
        rows.append(li);
    });
    root.replaceChildren(head, rows);
}

document.addEventListener("DOMContentLoaded", async () => {
    const course = document.getElementById("course");
    const search = document.getElementById("search");
    const state = { semester: "", query: "" };
    let fiches = null;

    const draw = () => {
        const t = TEXT[lang];
        document.documentElement.lang = lang;
        for (const node of document.querySelectorAll("[data-text]")) node.textContent = t[node.dataset.text];
        for (const node of document.querySelectorAll("[data-lang]")) {
            node.setAttribute("aria-pressed", String(node.dataset.lang === lang));
        }
        document.querySelector(".lang").setAttribute("aria-label", t.language);
        if (search) {
            search.placeholder = t.search;
            search.setAttribute("aria-label", t.search);
            document.getElementById("photo").alt = t.photo;
        }
        if (!fiches) return;
        if (course) drawCourse(fiches, course);
        else drawHome(fiches, state);
    };

    for (const button of document.querySelectorAll("[data-lang]")) {
        button.addEventListener("click", () => {
            lang = button.dataset.lang;
            try { localStorage.setItem("studyhub-lang", lang); } catch { /* stockage indisponible */ }
            draw();
        });
    }
    if (search) search.addEventListener("input", () => { state.query = search.value; if (fiches) drawHome(fiches, state); });
    draw();

    try {
        const response = await fetch("data/catalog.json", { cache: "no-cache" });
        if (!response.ok) throw new Error(response.status);
        fiches = (await response.json()).fiches.filter(visible);
        draw();
    } catch (error) {
        (course || document.getElementById("catalog")).textContent = TEXT[lang].error;
        console.error(error);
    }
});
