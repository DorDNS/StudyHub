// Compilation Typst hors du fil principal, pour que la saisie reste fluide.
import { createTypstCompiler } from "@myriaddreamin/typst.ts/compiler";
import { disableDefaultFontAssets, loadFonts, withAccessModel, withPackageRegistry } from "@myriaddreamin/typst.ts/options.init";
import { MemoryAccessModel } from "@myriaddreamin/typst.ts/fs/memory";

const BASE = new URL("../../typst/", self.location.href);
const access = new MemoryAccessModel();
const packages = new Map(); // "preview/nom/version" -> chemin monté
let index, compiler, server, ready;

const bytes = async (path) => {
    const response = await fetch(new URL(path, BASE));
    if (!response.ok) throw new Error(`Fichier introuvable : ${path}`);
    return new Uint8Array(await response.arrayBuffer());
};

async function start() {
    const fonts = await (await fetch(new URL("fonts/index.json", BASE))).json();
    index = await (await fetch(new URL("packages/index.json", BASE))).json();
    compiler = createTypstCompiler();
    await compiler.init({
        getModule: () => new URL("../js/typst/compiler.wasm", BASE).href,
        beforeBuild: [
            disableDefaultFontAssets(),
            loadFonts(await Promise.all(fonts.map((f) => bytes("fonts/" + f)))),
            withAccessModel(access),
            withPackageRegistry({ resolve: (s) => packages.get(`${s.namespace}/${s.name}/${s.version}`) }),
        ],
    });
    // Le serveur incrémental reste ouvert pendant toute la vie du worker
    await new Promise((resolve) => compiler.withIncrementalServer((s) => { server = s; resolve(); return new Promise(() => {}); }));
}

// Les paquets utilisés sont chargés avant la compilation (le compilateur les demande de façon synchrone)
async function need(source) {
    for (const [, key] of source.matchAll(/"@(preview\/[\w-]+:\d+\.\d+\.\d+)/g)) {
        const name = key.replace(":", "/");
        if (packages.has(name) || !index[name]) continue;
        const root = `/@memory/${name}`;
        packages.set(name, root);
        const contents = await Promise.all(index[name].map(async (file) => [file, await bytes(`packages/${name}/${file}`)]));
        for (const [file, data] of contents) {
            access.insertFile(`${root}/${file}`, data, new Date(0));
            if (file.endsWith(".typ")) await need(new TextDecoder().decode(data));
        }
    }
}

async function handle(message) {
    await (ready ||= start());
    if (message.type === "project") {
        compiler.resetShadow();
        server.reset();
    }
    for (const [path, data] of Object.entries(message.files || {})) {
        compiler.mapShadow("/" + path, data);
        if (path.endsWith(".typ")) await need(new TextDecoder().decode(data));
    }
    const started = performance.now();
    const output = await compiler.compile({ mainFilePath: "/main.typ", incrementalServer: server, diagnostics: "unix" });
    const vector = output.result;
    self.postMessage({
        id: message.id, ms: Math.round(performance.now() - started), vector,
        diagnostics: (output.diagnostics || []).map(String),
    }, vector ? [vector.buffer] : []);
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
    queue = queue.then(() => handle(data)).catch((error) => {
        if (!compiler) ready = null;
        self.postMessage({ id: data.id, failure: String(error.message || error) });
    });
};
