// Formulaire « Nouveau document » : semestre, module, document, dossiers.
import { WEB } from "./settings.js";

const $ = (id) => document.getElementById(id);

export const KINDS = { methods: "Fiche Méthodes", handout: "Polycopié", formulas: "Formulaire", revision: "Fiche de Révisions", recap: "Récap", notes: "Notes", online: "Cours en ligne" };
const FIELDS = { math: "Mathématiques", cs: "Informatique", phy: "Physique", gf: "Formation générale" };
const FORMAT_LABELS = { typst: "Typst", latex: "LaTeX", markdown: "Markdown" };
const EXT = { typst: "typ", latex: "tex", markdown: "md" };
export const FOLDER = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

export const slug = (value) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");

export function setupCreation({ subjects, submit, fail }) {
    const form = $("new-form");
    const dialog = $("new-dialog");
    const value = (name) => new FormData(form).get(name) || "";

    function chips(id, name, options, selected) {
        $(id).replaceChildren(...Object.entries(options).map(([key, label]) => {
            const chip = document.createElement("label");
            chip.className = "chip";
            const input = document.createElement("input");
            Object.assign(input, { type: "radio", name, value: key, checked: key === selected });
            const text = document.createElement("span");
            text.textContent = label;
            chip.append(input, text);
            return chip;
        }));
    }

    const semester = () => (value("semester") === "new" ? `S${Number($("new-semester").value) || ""}` : value("semester"));

    function modules(selected = "") {
        const list = subjects().filter((s) => s.semester === semester());
        $("new-module").replaceChildren(new Option("Nouveau module", ""),
            ...list.map((s) => new Option(s.code ? `${s.code} · ${s.name}` : s.name, s.key)));
        $("new-module").value = list.some((s) => s.key === selected) ? selected : "";
    }

    function free(base) {
        const used = new Set(subjects().flatMap((s) => [s.key, ...s.docs.map((d) => d.id)]));
        let id = base, n = 2;
        while (used.has(id)) id = `${base}-${n++}`;
        return id;
    }

    // Ce que le formulaire va créer
    function read() {
        const subject = subjects().find((s) => s.key === $("new-module").value);
        const name = subject ? subject.name : $("new-name").value.trim();
        const code = subject ? subject.code : $("new-code").value.trim().toUpperCase();
        const kind = value("kind");
        const format = kind === "online" ? "link" : value("format");
        const button = $("new-button").value.trim();
        const url = $("new-url").value.trim();
        const base = subject ? `${subject.key}-${slug(KINDS[kind])}` : slug(code || name);
        const id = base ? free(base) : "";
        const fiche = {
            title: name, label: button || KINDS[kind], kind,
            semester: subject ? subject.semester : semester(),
            category: subject ? subject.fiche.category || "cs" : value("category"),
            ...(code ? { code } : {}),
            ...(subject ? { parent: subject.key } : {}),
        };
        const folders = [...form.querySelectorAll("input[name=folder]:checked")].map((i) => i.value)
            .concat($("new-folders").value.split(",").map((f) => f.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean));
        return { id, name, code, format, fiche, button, url, folders: format === "link" ? [] : [...new Set(folders)], subject };
    }

    function refresh() {
        const existing = Boolean($("new-module").value);
        $("new-semester").hidden = value("semester") !== "new";
        $("new-module-fields").hidden = existing;
        $("new-name").required = !existing;
        const plan = read();
        const link = plan.format === "link";
        $("new-formats").hidden = $("new-folder-set").hidden = link;
        $("new-link").hidden = !link;
        $("new-url").required = link;
        $("new-button").placeholder = KINDS[value("kind")];
        const lines = [`${plan.fiche.semester || "S?"} / ${plan.name || "Nom du module"} / ${plan.fiche.label}`,
            ...(link ? [`    lien : ${plan.url || "https://..."}`] : [`    main.${EXT[plan.format]}`, ...plan.folders.map((f) => `    ${f}/`)])];
        $("new-tree").textContent = lines.join("\n");
    }

    form.addEventListener("input", (event) => {
        if (event.target.name === "semester" || event.target.id === "new-semester") modules();
        refresh();
    });
    $("new-cancel").addEventListener("click", () => dialog.close());
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        const plan = read();
        const bad = plan.folders.find((f) => !FOLDER.test(f) || f.startsWith("backups"));
        if (bad) return fail(`Nom de dossier invalide : ${bad} (lettres sans accent, chiffres, - et _).`);
        if (!/^S\d{1,2}$/.test(plan.fiche.semester)) return fail("Indique le numéro du semestre.");
        if (!plan.id) return fail("Indique le nom du module.");
        if (plan.format === "link" && !WEB.test(plan.url)) return fail("L'adresse du cours doit commencer par https://");
        fail("");
        submit(plan);
    });

    return {
        close: () => dialog.close(),
        open(subject) {
            form.reset();
            fail("");
            const all = [...new Set(subjects().map((s) => s.semester))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
            const chosen = subject?.semester || all.at(-1) || "new";
            chips("new-semesters", "semester", { ...Object.fromEntries(all.map((s) => [s, s])), new: "Autre" }, chosen);
            chips("new-categories", "category", FIELDS, "cs");
            chips("new-kinds", "kind", KINDS, "methods");
            chips("new-formats", "format", FORMAT_LABELS, "typst");
            modules(subject?.key);
            refresh();
            dialog.showModal();
        },
    };
}
