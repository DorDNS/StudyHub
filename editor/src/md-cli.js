// Publication : node md-render.mjs <dossier de la fiche> <sortie.json> <dossier des images>
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import { renderMarkdown } from "./markdown/render.js";

const [folder, output, assets, id] = process.argv.slice(2);
const root = realpathSync(folder);
const names = new Map();

// Les images locales sont copiées à côté du rendu ; rien hors du dossier de la fiche
function image(src) {
    if (/^[a-z]+:|^\/\//i.test(src)) return src;
    const path = resolve(root, decodeURIComponent(src.split(/[?#]/)[0]));
    if (!path.startsWith(root + sep) || !existsSync(path) || lstatSync(path).isSymbolicLink()
        || !realpathSync(path).startsWith(root + sep) || !/^\.(png|jpe?g|gif|webp|svg)$/i.test(extname(path))) return src;
    if (!names.has(path)) {
        const name = `${names.size + 1}-${basename(path).replace(/[^\w.-]/g, "_").slice(-80)}`;
        mkdirSync(assets, { recursive: true });
        copyFileSync(path, join(assets, name));
        names.set(path, name);
    }
    return `notes/${id}/${names.get(path)}`;
}

const note = renderMarkdown(readFileSync(join(root, "main.md"), "utf8"), { image });
writeFileSync(output, JSON.stringify(note));
