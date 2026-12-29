// Affiche une note rendue : assainissement, blocs interactifs, diagrammes chargés à la demande.
import DOMPurify from "dompurify";

DOMPurify.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "iframe" && !/^https:\/\//i.test(node.getAttribute("src") || "")) node.remove();
});
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    // Pas d'accès à la page depuis un cadre intégré ; les liens sortants n'ont pas de référence vers elle
    if (node.tagName === "IFRAME") {
        node.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-presentation");
        node.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
        if (new URL(node.getAttribute("src"), location.href).origin === location.origin) node.remove();
    }
    if (node.tagName === "A" && node.getAttribute("target")) node.setAttribute("rel", "noopener noreferrer");
    if (node.tagName === "INPUT" && node.getAttribute("type") !== "checkbox") node.remove();
});

export const clean = (html) => DOMPurify.sanitize(html, {
    ADD_TAGS: ["iframe", "semantics", "annotation"],
    ADD_ATTR: ["allowfullscreen", "loading", "target", "encoding"],
    FORBID_TAGS: ["form", "button", "textarea", "select", "base", "meta", "link", "object", "embed"],
    ADD_URI_SAFE_ATTR: [],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|blob:|data:image\/|#|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
});

const loading = {};
const drawn = new Map(); // évite de redessiner un diagramme inchangé à chaque frappe

function library(kind, base) {
    loading[kind] ||= new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = `${base}js/diagrams/${kind}.js`;
        script.onload = () => resolve(window.studyDiagrams[kind]);
        script.onerror = () => { delete loading[kind]; reject(new Error("Module de diagramme introuvable.")); };
        document.head.append(script);
    });
    return loading[kind];
}

export async function showNote(target, note, base = "") {
    target.dir = note.dir || "ltr";
    target.innerHTML = clean(note.html);
    const diagrams = [...target.querySelectorAll("pre.diagram")];
    for (const block of diagrams) {
        const { kind, options = "" } = block.dataset;
        const code = block.textContent;
        const key = `${kind}\n${options}\n${code}`;
        const box = document.createElement("div");
        box.className = `drawing ${kind}`;
        block.replaceWith(box);
        if (drawn.has(key)) { box.append(drawn.get(key).cloneNode(true)); continue; }
        try {
            const draw = await library(kind, base);
            const holder = document.createElement("div");
            box.append(holder);
            await draw(holder, code, options);
            if (kind !== "markmap" && kind !== "vega") drawn.set(key, holder.cloneNode(true));
        } catch (error) {
            const message = document.createElement("p");
            message.className = "drawing-error";
            message.textContent = `${kind} : ${String(error.message || error).split("\n")[0]}`;
            const source = document.createElement("pre");
            source.textContent = code;
            box.replaceChildren(message, source);
        }
    }
}

export function interactions(root) {
    const reveal = (event) => {
        const secret = event.target.closest?.(".secret");
        if (secret && (event.type === "click" || event.key === "Enter")) secret.classList.toggle("shown");
    };
    root.addEventListener("click", reveal);
    root.addEventListener("keydown", reveal);
    root.addEventListener("click", (event) => {
        const anchor = event.target.closest?.('a[href^="#"]');
        if (!anchor) return;
        event.preventDefault();
        const id = decodeURIComponent(anchor.getAttribute("href").slice(1));
        root.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth" });
    });
}
