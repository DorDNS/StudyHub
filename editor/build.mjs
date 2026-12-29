// Construit l'éditeur, le lecteur Markdown et le moteur utilisé par GitHub Actions.
import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const common = { bundle: true, minify: true, legalComments: "eof", logLevel: "warning", target: "es2022" };
const browser = { ...common, format: "iife" };

await esbuild.build({ ...browser, entryPoints: ["src/app.js"], outfile: "../js/admin.bundle.js" });
await esbuild.build({ ...browser, entryPoints: ["src/typst-worker.js"], outfile: "../js/typst/worker.js" });
await esbuild.build({ ...browser, entryPoints: ["src/reader.js"], outfile: "../js/note.bundle.js" });
await esbuild.build({ ...browser, entryPoints: ["src/preview.js"], outfile: "../js/preview.bundle.js" });
for (const file of readdirSync("src/markdown/diagrams")) {
    await esbuild.build({ ...browser, entryPoints: [`src/markdown/diagrams/${file}`], outfile: `../js/diagrams/${file}` });
}
await esbuild.build({
    ...common, entryPoints: ["src/md-cli.js"], outfile: "../tools/md-render.mjs", platform: "node", format: "esm",
    banner: { js: 'import{createRequire}from"node:module";const require=createRequire(import.meta.url);' },
});

/* Le code de liaison de typst.ts crée quelques fonctions constantes avec « new Function », que la
   politique de sécurité interdit. On les remplace par une table fixe plutôt que d'autoriser unsafe-eval. */
const TABLE = 'const __stubs={"return 0":()=>0,"return true":()=>true,"path\\u0000return path":(x)=>x,dummy:()=>{throw new Error("accès non initialisé")}};'
    + 'const __stub=(...p)=>{const k=p.join("\\u0000");if(/Dummy (AccessModel|Registry)/.test(k))return __stubs.dummy;if(!Object.hasOwn(__stubs,k))throw new Error("code refusé");return __stubs[k]};\n';
for (const [entry, output] of [["src/typst-worker.js", "../js/typst/worker.js"], ["src/app.js", "../js/admin.bundle.js"]]) {
    await esbuild.build({ ...browser, minify: false, entryPoints: [entry], outfile: output });
    let code = readFileSync(output, "utf8")
        .replace(/new Function\((getStringFromWasm0\(\w+, \w+\)(?:, getStringFromWasm0\(\w+, \w+\))?)\)/g, "__stub($1)")
        .replace(/new Function\("m", "return import\(m\)"\)/g, '(() => Promise.reject(new Error("import désactivé")))');
    if (/new Function\(/.test(code)) throw new Error(`Évaluation de code restante dans ${output}`);
    const { code: small } = await esbuild.transform(TABLE + code, { minify: true, legalComments: "eof", target: "es2022" });
    writeFileSync(output, small);
}

mkdirSync("../vendor/fonts", { recursive: true });
for (const [family, weights] of [["schibsted-grotesk", [400, 500, 600, 800]], ["azeret-mono", [400, 500, 600]]]) {
    for (const w of weights) copyFileSync(`node_modules/@fontsource/${family}/files/${family}-latin-${w}-normal.woff2`, `../vendor/fonts/${family}-${w}.woff2`);
}
copyFileSync("node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm", "../js/typst/compiler.wasm");
copyFileSync("node_modules/@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm", "../js/typst/renderer.wasm");
