// Affiche les pages compilées par le worker. Seules les pages visibles sont dessinées.
import { createTypstRenderer } from "@myriaddreamin/typst.ts/renderer";

let renderer = null;

export function createTypstPreview(scroller, report) {
    let worker = null, session = null, closeSession = null;
    let project = null;        // identifiant de la fiche chargée dans le worker
    let sent = new Map();      // chemin -> contenu déjà envoyé
    let busy = false, waiting = null, sequence = 0, zoom = 1;
    let pages = [], drawing = Promise.resolve();
    const visible = new Set();
    const sheet = document.createElement("div");
    sheet.className = "sheet";

    const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const page = pages.find((p) => p.node === entry.target);
            if (!page) continue;
            if (entry.isIntersecting) { visible.add(page); draw(page); } else visible.delete(page);
        }
        announce();
    }, { root: scroller, rootMargin: "200px" });
    scroller.addEventListener("scroll", () => announce(), { passive: true });

    function announce() {
        const top = scroller.getBoundingClientRect().top;
        const current = pages.findIndex((p) => p.node.getBoundingClientRect().bottom > top + 60);
        report({ pages: pages.length ? `page ${Math.max(current, 0) + 1} / ${pages.length}` : "" });
    }

    function draw(page) {
        drawing = drawing.then(async () => {
            if (!page.dirty || !session || !pages.includes(page)) return;
            page.dirty = false;
            const width = page.node.clientWidth || 500;
            const scale = (width / page.width) * Math.min(window.devicePixelRatio || 1, 2);
            page.canvas.width = Math.ceil(page.width * scale);
            page.canvas.height = Math.ceil(page.height * scale);
            await renderer.renderCanvas({
                renderSession: session, canvas: page.canvas.getContext("2d"),
                pageOffset: page.offset, pixelPerPt: scale, backgroundColor: "#ffffff",
            });
        }).catch((error) => report({ error: String(error.message || error) }));
    }

    function layout() {
        const infos = session.retrievePagesInfo();
        while (pages.length > infos.length) {
            const page = pages.pop();
            observer.unobserve(page.node);
            visible.delete(page);
            page.node.remove();
        }
        infos.forEach((info, i) => {
            let page = pages[i];
            if (!page) {
                const node = document.createElement("div");
                node.className = "page";
                const canvas = document.createElement("canvas");
                node.append(canvas);
                sheet.append(node);
                page = pages[i] = { node, canvas, offset: info.pageOffset };
                observer.observe(node);
            }
            Object.assign(page, { width: info.width, height: info.height, offset: info.pageOffset, dirty: true });
            page.node.style.aspectRatio = `${info.width} / ${info.height}`;
        });
        for (const page of visible) draw(page);
        announce();
    }

    async function openSession() {
        closeSession?.();
        if (!renderer) {
            const instance = createTypstRenderer();
            await instance.init({ getModule: () => new URL("js/typst/renderer.wasm", location.href).href });
            renderer = instance;
        }
        await new Promise((resolve) => renderer.runWithSession((s) => {
            session = s;
            resolve();
            return new Promise((close) => (closeSession = close));
        }));
    }

    function startWorker() {
        worker = new Worker("js/typst/worker.js");
        worker.onmessage = async ({ data }) => {
            busy = false;
            if (data.id === sequence && (!waiting || waiting[0] === project)) {
                if (data.failure) {
                    project = null;
                    report({ error: data.failure });
                } else {
                    if (data.vector) {
                        renderer.manipulateData({ renderSession: session, action: "merge", data: data.vector });
                        layout();
                    }
                    report({ ms: data.ms, ok: Boolean(data.vector), diagnostics: data.diagnostics });
                }
            }
            if (waiting) { const next = waiting; waiting = null; update(...next); }
        };
        worker.onerror = () => { busy = false; project = null; report({ error: "Le compilateur s'est arrêté." }); worker.terminate(); worker = null; };
    }

    // files : Map chemin -> Uint8Array ; seuls les fichiers modifiés sont renvoyés au compilateur
    async function update(id, files) {
        scroller.replaceChildren(sheet);
        if (busy) { waiting = [id, files]; return; }
        busy = true;
        if (!worker) startWorker();
        const fresh = project !== id || [...sent.keys()].some((path) => !files.has(path));
        if (fresh) {
            project = id;
            sent = new Map();
            observer.disconnect();
            visible.clear();
            pages = [];
            sheet.replaceChildren();
            scroller.scrollTop = 0;
            report({ loading: true });
            await openSession();
        }
        const changed = {};
        for (const [path, data] of files) {
            const before = sent.get(path);
            if (before && before.length === data.length && before.every((v, i) => v === data[i])) continue;
            sent.set(path, data);
            changed[path] = data;
        }
        worker.postMessage({ id: ++sequence, type: fresh ? "project" : "update", files: changed });
    }

    return {
        update,
        zoom(step) {
            zoom = Math.min(Math.max(zoom + step, 0.5), 2.5);
            sheet.style.width = `${zoom * 100}%`;
            for (const page of pages) page.dirty = true;
            for (const page of visible) draw(page);
        },
    };
}
