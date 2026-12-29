// Aperçu Markdown, dans un cadre isolé (origine opaque) : il ne peut pas lire l'éditeur ni son jeton.
import { renderMarkdown } from "./markdown/render.js";
import { interactions, showNote } from "./markdown/view.js";

const article = document.getElementById("note");
let urls = new Map();
let latest = null, running = false;

async function draw() {
    if (running) return;
    running = true;
    while (latest) {
        const { source, images } = latest;
        latest = null;
        for (const [name, file] of Object.entries(images || {})) {
            if (!urls.has(name + file.sha)) urls.set(name + file.sha, URL.createObjectURL(new Blob([file.bytes], { type: file.type })));
        }
        const image = (src) => {
            const name = decodeURIComponent(src.split(/[?#]/)[0]).replace(/^\.\//, "");
            return images?.[name] ? urls.get(name + images[name].sha) : src;
        };
        const scroll = document.scrollingElement.scrollTop;
        const started = performance.now();
        try {
            const note = renderMarkdown(source, { image });
            await showNote(article, note);
        } catch (error) {
            article.textContent = String(error.message || error);
        }
        document.scrollingElement.scrollTop = scroll;
        parent.postMessage({ type: "drawn", ms: Math.round(performance.now() - started) }, "*");
    }
    running = false;
}

interactions(article);
addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.type !== "render") return;
    latest = event.data;
    draw();
});
parent.postMessage({ type: "ready" }, "*");
