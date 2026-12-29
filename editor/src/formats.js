// Un format = une entrée ici (éditeur) et une commande dans tools/build.py (compilation)
import { StreamLanguage } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { stex } from "@codemirror/legacy-modes/mode/stex";

// Coloration Typst simple : commentaires, titres, maths, code (#), chaînes, étiquettes
const typst = StreamLanguage.define({
    name: "typst",
    startState: () => ({ comment: false, math: false }),
    token(stream, state) {
        if (state.comment) {
            if (stream.match(/^.*?\*\//)) state.comment = false;
            else stream.skipToEnd();
            return "comment";
        }
        if (stream.match("/*")) { state.comment = true; return "comment"; }
        if (stream.match(/^\/\/.*/)) return "comment";
        if (stream.match(/^\\./)) return "escape";
        if (stream.eat("$")) { state.math = !state.math; return "keyword"; }
        if (state.math) {
            if (stream.match(/^[A-Za-z]{2,}/)) return "atom";
            stream.next();
            return "number";
        }
        if (stream.sol() && stream.match(/^\s*=+\s.*/)) return "heading";
        if (stream.match(/^#[A-Za-z_][\w-]*/)) return "keyword";
        if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return "string";
        if (stream.match(/^(<[\w:.-]+>|@[\w:.-]+)/)) return "labelName";
        if (stream.match(/^\d+(\.\d+)?(pt|mm|cm|in|em|%)?/)) return "number";
        stream.next();
        return null;
    },
    languageData: { commentTokens: { line: "//", block: { open: "/*", close: "*/" } } },
});

export const FORMATS = {
    latex: {
        ext: "tex",
        language: () => StreamLanguage.define(stex),
        template: "\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage[T1]{fontenc}\n\n\\begin{document}\n\n\\end{document}\n",
        errorLine: /^l\.(\d+)/m,
    },
    typst: {
        ext: "typ",
        language: () => typst,
        template: "#set page(paper: \"a4\")\n\n= Titre\n\n",
        errorLine: /main\.typ:(\d+):/,
    },
    markdown: {
        ext: "md",
        language: () => markdown(),
        template: "---\ntitle: Titre\n---\n\n",
        errorLine: /line (\d+)/,
    },
};

export const mainFile = (format) => `main.${FORMATS[format].ext}`;
export const formatOfFile = (name) =>
    Object.keys(FORMATS).find((f) => name.toLowerCase().endsWith("." + FORMATS[f].ext));
