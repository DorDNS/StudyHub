// Markdown compatible HackMD vers HTML. Utilisé dans le navigateur (aperçu) et par Node (publication).
// Le HTML produit est toujours assaini avant affichage (voir view.js).
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import deflist from "markdown-it-deflist";
import abbr from "markdown-it-abbr";
import ins from "markdown-it-ins";
import mark from "markdown-it-mark";
import sub from "markdown-it-sub";
import sup from "markdown-it-sup";
import { full as emoji } from "markdown-it-emoji";
import katex from "katex";
import hljs from "highlight.js/lib/common";
import scala from "highlight.js/lib/languages/scala";
import latex from "highlight.js/lib/languages/latex";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import { containers, embeds, math, inlineExtras, core } from "./rules.js";

hljs.registerLanguage("scala", scala);
hljs.registerLanguage("latex", latex);
hljs.registerLanguage("dockerfile", dockerfile);

export const DIAGRAMS = ["mermaid", "graphviz", "sequence", "flow", "abc", "vega", "markmap", "pseudocode", "plantuml", "fretboard"];

// En-tête YAML : seules les clés utiles à l'affichage sont lues
function frontMatter(source) {
    const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source);
    if (!match) return { meta: {}, body: source };
    const meta = {};
    let key = null;
    for (const line of match[1].split(/\r?\n/)) {
        const pair = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
        const item = /^\s*-\s+(.*)$/.exec(line);
        if (pair) {
            key = pair[1];
            meta[key] = pair[2].replace(/^["']|["']$/g, "").trim();
        } else if (item && key === "tags") {
            meta.tags = [].concat(meta.tags || [], item[1].trim());
        }
    }
    return { meta, body: source.slice(match[0].length) };
}

// Tailles d'image HackMD « ![a](url =200x100) » : transmises par le titre, hors blocs de code
function imageSizes(source) {
    let fence = null;
    return source.split("\n").map((line) => {
        const open = /^\s*(`{3,}|~{3,})/.exec(line);
        if (open) {
            if (!fence) fence = open[1];
            else if (open[1].startsWith(fence)) fence = null;
            return line;
        }
        if (fence) return line;
        return line.replace(/(!\[[^\]]*\]\(\s*[^\s)]+)\s+=(\d*%?)x(\d*%?)\s*\)/g, '$1 "=$2x$3")');
    }).join("\n");
}

function csvTable(code, header, escape) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < code.length; i++) {
        const c = code[i];
        if (quoted) {
            if (c === '"' && code[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ",") { row.push(cell); cell = ""; }
        else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
        else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const line = (cells, tag) => `<tr>${cells.map((v) => `<${tag}>${escape(v.trim())}</${tag}>`).join("")}</tr>`;
    const head = header && rows.length ? `<thead>${line(rows.shift(), "th")}</thead>` : "";
    return `<table class="csv">${head}<tbody>${rows.map((r) => line(r, "td")).join("")}</tbody></table>\n`;
}

function fence(md, tokens, index, env) {
    const token = tokens[index];
    const info = token.info.trim();
    const escape = md.utils.escapeHtml;
    let lang = info.split(/\s+/)[0] || "";
    const attrs = info.slice(lang.length).trim();
    let wrap = false, numbers = null;
    if (lang.endsWith("!")) { wrap = true; lang = lang.slice(0, -1); }
    const numbered = /^(.*?)=(\+|\d*)$/.exec(lang);
    if (numbered) {
        lang = numbered[1];
        numbers = numbered[2] === "+" ? env.nextLine || 1 : Number(numbered[2] || 1);
    }
    if (lang.endsWith("!")) { wrap = true; lang = lang.slice(0, -1); }
    lang = lang.replace(/\{.*$/, "");

    if (lang === "csvpreview") return csvTable(token.content.replace(/\n$/, ""), /header\s*=\s*"?true/.test(info), escape);
    if (DIAGRAMS.includes(lang)) {
        const options = info.slice(info.indexOf(lang) + lang.length).trim();
        return `<pre class="diagram" data-kind="${lang}" data-options="${escape(options)}">${escape(token.content)}</pre>\n`;
    }
    const code = token.content.replace(/\n$/, "");
    const known = lang && hljs.getLanguage(lang);
    const html = known ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : escape(code);
    let gutter = "";
    if (numbers !== null) {
        const count = code.split("\n").length;
        env.nextLine = numbers + count;
        gutter = `<span class="gutter" aria-hidden="true">${Array.from({ length: count }, (_, i) => numbers + i).join("\n")}</span>`;
    }
    const classes = ["code", wrap ? "wrap" : "", gutter ? "numbered" : ""].filter(Boolean).join(" ");
    return `<pre class="${classes}"${attrs ? ` title="${escape(attrs)}"` : ""}>${gutter}<code class="hljs">${html}</code></pre>\n`;
}

export function renderMarkdown(source, { image = (src) => src } = {}) {
    const { meta, body } = frontMatter(source.replaceAll("\r\n", "\n"));
    const md = new MarkdownIt({ html: true, linkify: true, typographer: true, breaks: meta.breaks !== "false" });
    md.disable("smartquotes");
    md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
    for (const plugin of [footnote, deflist, abbr, ins, mark, sub, sup, emoji]) md.use(plugin);
    const env = { tags: [], headings: [] };
    md.use(math, katex).use(containers).use(embeds).use(inlineExtras).use(core);
    md.renderer.rules.fence = (tokens, index, options, e) => fence(md, tokens, index, e);

    const link = md.renderer.rules.link_open || ((t, i, o, e, self) => self.renderToken(t, i, o));
    md.renderer.rules.link_open = (tokens, i, options, e, self) => {
        let href = tokens[i].attrGet("href") || "";
        if (/^\/(@|s\/|_uploads\/)/.test(href)) tokens[i].attrSet("href", (href = "https://hackmd.io" + href));
        if (/^https?:/i.test(href)) {
            tokens[i].attrSet("target", "_blank");
            tokens[i].attrSet("rel", "noopener noreferrer");
        }
        return link(tokens, i, options, e, self);
    };
    const img = md.renderer.rules.image;
    md.renderer.rules.image = (tokens, i, options, e, self) => {
        const token = tokens[i];
        let src = token.attrGet("src") || "";
        if (/^\/_uploads\//.test(src)) src = "https://hackmd.io" + src;
        token.attrSet("src", image(src));
        const size = /^=(\d*%?)x(\d*%?)$/.exec(token.attrGet("title") || "");
        if (size) {
            token.attrs = token.attrs.filter(([name]) => name !== "title");
            if (size[1]) token.attrSet("width", size[1]);
            if (size[2]) token.attrSet("height", size[2]);
        }
        token.attrSet("loading", "lazy");
        return img(tokens, i, options, e, self);
    };

    const html = md.render(imageSizes(body), env);
    const toc = env.headings.filter((h) => h.level <= 3);
    const nav = `<nav class="toc"><ul>${toc.map((h) => `<li class="l${h.level}"><a href="#${md.utils.escapeHtml(h.id)}">${md.utils.escapeHtml(h.text)}</a></li>`).join("")}</ul></nav>`;
    const tags = [...new Set([].concat(meta.tags || []).flatMap((t) => String(t).replace(/^\[|\]$/g, "").split(",")).map((t) => t.trim()).filter(Boolean).concat(env.tags))];
    return {
        html: html.replaceAll("<!--toc-->", nav),
        title: meta.title || env.headings.find((h) => h.level === 1)?.text || "",
        tags, toc,
        dir: meta.dir === "rtl" ? "rtl" : "ltr",
        lang: meta.lang || "",
    };
}
