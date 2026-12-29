// Construit les cartes à partir de data/catalog.json
const CATEGORIES = {
    math: "Mathematics",
    cs: "Computer Science",
    phy: "Physics & Electronics",
    gf: "General Formation",
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

// Seuls les PDF locaux, les pages du site et les liens https sont acceptés
function safeHref(entry) {
    const href = entry.page || entry.pdf || entry.url || "";
    if (/^https:\/\//.test(href)) return href;
    if (/^(pdf\/)?[\w-]+\.(pdf|html)$/.test(href)) return href;
    if (entry.items) return "course.html?id=" + encodeURIComponent(entry.id);
    return null;
}

function card(entry, label, labelClass) {
    const node = el("div", "study-card");
    node.append(el("div", "category-label " + labelClass, label));
    if (entry.semester) node.append(el("span", "semester", entry.semester));

    const content = el("div", "content");
    const title = el("h3");
    if (entry.subtitle) {
        title.append(el("strong", "", entry.title), el("span", "", entry.subtitle));
    } else {
        title.textContent = entry.title;
    }
    content.append(title);
    node.append(content);

    const href = safeHref(entry);
    if (href) {
        const link = el("a", "card-link");
        link.href = href;
        link.setAttribute("aria-label", [entry.title, entry.subtitle].filter(Boolean).join(", "));
        if (!entry.page && !entry.items) {
            link.target = "_blank";
            link.rel = "noopener";
        }
        node.append(link);
    }
    return node;
}

const normalize = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function renderHome(fiches, grid) {
    const search = document.getElementById("search");
    const category = document.getElementById("filter-category");
    const semester = document.getElementById("filter-semester");
    const empty = document.getElementById("empty");

    for (const [value, name] of Object.entries(CATEGORIES)) category.add(new Option(name, value));
    const semesters = [...new Set(fiches.map((f) => f.semester))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const value of semesters) semester.add(new Option(value, value));

    const draw = () => {
        const query = normalize(search.value.trim());
        const visible = fiches.filter((f) => {
            const text = [f.title, ...(f.items || []).map((i) => i.title + " " + (i.subtitle || ""))].join(" ");
            return (!category.value || f.category === category.value)
                && (!semester.value || f.semester === semester.value)
                && normalize(text).includes(query);
        });
        grid.replaceChildren(...visible.map((f) =>
            card(f, CATEGORIES[f.category] || f.category, "category-" + f.category)));
        empty.hidden = visible.length > 0;
    };

    for (const input of [search, category, semester]) input.addEventListener("input", draw);
    draw();
}

function renderCourse(fiches, grid) {
    const id = grid.dataset.course || new URLSearchParams(location.search).get("id");
    const course = fiches.find((f) => f.id === id);
    const heading = document.getElementById("course-title");
    if (!course) {
        heading.textContent = "Course not found";
        return;
    }
    heading.textContent = course.pageTitle || course.title;
    document.title = heading.textContent;
    grid.replaceChildren(...(course.items || []).filter((i) => !i.draft)
        .map((i) => card(i, i.badge || "Fiche", "")));
}

document.addEventListener("DOMContentLoaded", async () => {
    const grid = document.getElementById("cards");
    try {
        const response = await fetch("data/catalog.json", { cache: "no-cache" });
        if (!response.ok) throw new Error(response.status);
        const fiches = (await response.json()).fiches.filter((f) => !f.draft);
        if (grid.dataset.view === "home") renderHome(fiches, grid);
        else renderCourse(fiches, grid);
    } catch (error) {
        grid.textContent = "The study content could not be loaded. Please refresh the page.";
        console.error(error);
    }
});
