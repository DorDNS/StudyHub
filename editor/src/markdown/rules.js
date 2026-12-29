// Règles propres à HackMD, au-delà du Markdown standard.

/* ---------- Formules ---------- */
export function math(md, katex) {
    const tex = (content, display) => katex.renderToString(content, { displayMode: display, throwOnError: false, strict: "ignore" });

    md.inline.ruler.before("escape", "math", (state, silent) => {
        const { src, pos, posMax } = state;
        if (src[pos] !== "$") return false;
        const marker = src[pos + 1] === "$" ? "$$" : "$";
        const start = pos + marker.length;
        if (marker === "$" && (!src[start] || /\s/.test(src[start]))) return false;
        let end = start;
        for (;;) {
            end = src.indexOf(marker, end);
            if (end < 0 || end >= posMax) return false;
            let slashes = 0;
            while (src[end - 1 - slashes] === "\\") slashes++;
            if (slashes % 2 === 0 && (marker === "$$" || (!/\s/.test(src[end - 1]) && !/\d/.test(src[end + 1] || "")))) break;
            end += 1;
        }
        if (end === start) return false;
        if (!silent) {
            const token = state.push("math", "span", 0);
            token.content = src.slice(start, end);
            token.meta = { display: marker === "$$" };
        }
        state.pos = end + marker.length;
        return true;
    });
    md.renderer.rules.math = (tokens, i) => tex(tokens[i].content, tokens[i].meta.display);

    md.block.ruler.before("fence", "math_block", (state, startLine, endLine, silent) => {
        if (state.sCount[startLine] - state.blkIndent >= 4) return false;
        const lineAt = (n) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]).trimEnd();
        const first = lineAt(startLine);
        const environment = /^\\begin\{([a-z]+\*?)\}/.exec(first);
        if (!first.startsWith("$$") && !environment) return false;
        const close = environment ? `\\end{${environment[1]}}` : "$$";
        const lines = [];
        let line = startLine, found = false;
        if (!environment && first.length > 2) {
            if (first.endsWith("$$") && first.length >= 4) { lines.push(first.slice(2, -2)); found = true; }
            else if (first.slice(2).includes("$$")) return false;
            else lines.push(first.slice(2));
        } else if (environment) {
            lines.push(first);
            found = first.includes(close);
        }
        while (!found && ++line < endLine) {
            if (state.sCount[line] < state.blkIndent && lineAt(line)) break;
            const text = lineAt(line);
            if (text.endsWith(close)) {
                lines.push(environment ? text : text.slice(0, -2));
                found = true;
            } else lines.push(text);
        }
        if (!found) return false;
        if (silent) return true;
        const token = state.push("math_block", "div", 0);
        token.content = lines.join("\n");
        token.map = [startLine, line + 1];
        state.line = line + 1;
        return true;
    }, { alt: ["paragraph", "reference", "blockquote", "list"] });
    md.renderer.rules.math_block = (tokens, i) => `<div class="math">${tex(tokens[i].content, true)}</div>\n`;
}

/* ---------- Blocs :::type ---------- */
export function containers(md) {
    md.block.ruler.before("fence", "container", (state, startLine, endLine, silent) => {
        const lineAt = (n) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
        if (state.sCount[startLine] - state.blkIndent >= 4) return false;
        const open = /^(:{3,})\s*([A-Za-z][\w-]*)\s*(.*)$/.exec(lineAt(startLine));
        if (!open) return false;
        const [, colons, type, rest] = open;
        if (!["success", "info", "warning", "danger", "spoiler"].includes(type)) return false;
        if (silent) return true;
        let line = startLine, closed = false, fence = null, depth = 0;
        while (++line < endLine) {
            const text = lineAt(line).trimEnd();
            const mark = /^(`{3,}|~{3,})/.exec(text);
            if (mark) {
                if (!fence) fence = mark[1];
                else if (mark[1].startsWith(fence)) fence = null;
            }
            if (fence) continue;
            const inner = /^(:{3,})\s*(\S*)/.exec(text);
            if (!inner || inner[1].length !== colons.length) continue;
            if (inner[2]) depth++;
            else if (depth) depth--;
            else { closed = true; break; }
        }
        const oldMax = state.lineMax, oldParent = state.parentType;
        state.parentType = "container";
        state.lineMax = line;
        const token = state.push("container_open", type === "spoiler" ? "details" : "div", 1);
        token.block = true;
        token.meta = { type, rest: rest.trim() };
        token.map = [startLine, line];
        state.md.block.tokenize(state, startLine + 1, line);
        const end = state.push("container_close", token.tag, -1);
        end.block = true;
        state.parentType = oldParent;
        state.lineMax = oldMax;
        state.line = line + (closed ? 1 : 0);
        return true;
    }, { alt: ["paragraph", "reference", "blockquote", "list"] });

    md.renderer.rules.container_open = (tokens, i, options, env) => {
        const { type, rest } = tokens[i].meta;
        if (type === "spoiler") {
            const open = /\{\s*state\s*=\s*"?open"?\s*\}/.test(rest);
            const title = rest.replace(/\{[^}]*\}\s*$/, "").trim();
            return `<details class="spoiler"${open ? " open" : ""}><summary>${title ? md.renderInline(title) : "Détails"}</summary>\n`;
        }
        const extra = rest.split(/\s+/).filter((c) => /^[\w-]+$/.test(c)).join(" ");
        return `<div class="box ${type} ${extra}">\n`;
    };
    md.renderer.rules.container_close = (tokens, i) => `</${tokens[i].tag}>\n`;
}

/* ---------- {%service valeur %} ---------- */
function embed(name, value, escape) {
    const card = (href, label) => `<p class="embed-link"><a href="${escape(href)}" target="_blank" rel="noopener noreferrer"><strong>${label}</strong> ${escape(href)}</a></p>\n`;
    const frame = (src, ratio = "video") => `<div class="embed ${ratio}"><iframe src="${escape(src)}" loading="lazy" allowfullscreen></iframe></div>\n`;
    const https = /^https:\/\/[^\s"'<>]+$/.test(value);
    const slug = /^[\w@./-]+$/.test(value);
    switch (name) {
        case "youtube": return slug ? frame("https://www.youtube-nocookie.com/embed/" + value) : "";
        case "vimeo": return /^\d+$/.test(value) ? frame("https://player.vimeo.com/video/" + value) : "";
        case "figma": return https ? frame("https://www.figma.com/embed?embed_host=hackmd&url=" + encodeURIComponent(value), "page") : "";
        case "pdf": return https ? frame(value, "page") + card(value, "PDF") : "";
        case "hackmd": return slug ? frame("https://hackmd.io/" + value.replace(/^\//, ""), "page") : "";
        case "gist": return slug ? card("https://gist.github.com/" + value, "Gist") : "";
        case "slideshare": return slug ? card("https://www.slideshare.net/" + value, "SlideShare") : "";
        case "speakerdeck": return slug ? card("https://speakerdeck.com/" + value, "Speaker Deck") : "";
        case "preview": return https ? card(value, "Lien") : "";
        default: return "";
    }
}
export function embeds(md) {
    md.block.ruler.before("paragraph", "embed", (state, startLine, endLine, silent) => {
        const text = state.src.slice(state.bMarks[startLine] + state.tShift[startLine], state.eMarks[startLine]).trim();
        const match = /^\{%\s*(\w+)\s+(\S+?)\s*%\}$/.exec(text);
        if (!match) return false;
        const html = embed(match[1], match[2], md.utils.escapeHtml);
        if (!html) return false;
        if (!silent) {
            state.push("html_block", "", 0).content = html;
            state.line = startLine + 1;
        }
        return true;
    }, { alt: ["paragraph"] });
}

/* ---------- ||secret||, {base|lecture}, pastilles de couleur, mentions ---------- */
export function inlineExtras(md) {
    md.inline.ruler.before("emphasis", "ruby", (state, silent) => {
        if (state.src[state.pos] !== "{") return false;
        const match = /^\{([^{}|\n]+)\|([^{}|\n]+)\}/.exec(state.src.slice(state.pos));
        if (!match) return false;
        if (!silent) state.push("ruby", "ruby", 0).meta = { base: match[1], reading: match[2] };
        state.pos += match[0].length;
        return true;
    });
    md.renderer.rules.ruby = (tokens, i) =>
        `<ruby>${md.utils.escapeHtml(tokens[i].meta.base)}<rp>(</rp><rt>${md.utils.escapeHtml(tokens[i].meta.reading)}</rt><rp>)</rp></ruby>`;

    const code = md.renderer.rules.code_inline;
    md.renderer.rules.code_inline = (tokens, i, options, env, self) => {
        const html = code(tokens, i, options, env, self);
        const color = /^#[0-9a-fA-F]{6}$/.exec(tokens[i].content);
        return color ? `${html}<span class="swatch" style="background:${color[0]}"></span>` : html;
    };
}

/* ---------- Titres, [TOC], alertes GitHub, citations signées, couleurs, tâches, étiquettes ---------- */
const ALERTS = { note: "Note", tip: "Astuce", important: "Important", warning: "Attention", caution: "Prudence" };
const COLOR = /\[color=\s*(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)\s*\]/;

export function core(md) {
    md.core.ruler.before("replacements", "hackmd", (state) => {
        const { tokens, env } = state;
        const used = new Map();
        const quotes = [];
        let item = null;
        const text = (token) => (token.children || []).filter((c) => c.type === "text" || c.type === "code_inline").map((c) => c.content).join("");
        const strip = (inline, pattern) => {
            for (const child of inline.children) {
                if (child.type === "text") child.content = child.content.replace(pattern, "");
            }
        };
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.type === "blockquote_open") quotes.push({ token, first: true });
            else if (token.type === "blockquote_close") {
                const quote = quotes.pop();
                if (quote?.by) {
                    const footer = new state.Token("html_block", "", 0);
                    footer.content = `<footer class="by">${quote.by}</footer>\n`;
                    tokens.splice(i, 0, footer);
                    i++;
                }
            } else if (token.type === "list_item_open") item = token;
            else if (token.type === "heading_open") {
                const inline = tokens[i + 1];
                const content = text(inline).trim();
                const tags = /^tags:\s*(.*)$/i.exec(inline.content.trim());
                if (token.tag === "h6" && tags) {
                    env.tags.push(...(tags[1].match(/`[^`]+`/g) || tags[1].split(",")).map((t) => t.replace(/`/g, "").trim()).filter(Boolean));
                    tokens.splice(i, 3);
                    i--;
                    continue;
                }
                const base = content.replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/g, "-") || "titre";
                const count = used.get(base) || 0;
                used.set(base, count + 1);
                const id = count ? `${base}-${count}` : base;
                token.attrSet("id", id);
                env.headings.push({ level: Number(token.tag.slice(1)), text: content, id });
            } else if (token.type === "inline") {
                if (/^\[toc\]$/i.test(token.content.trim()) && tokens[i - 1]?.type === "paragraph_open") {
                    const toc = new state.Token("html_block", "", 0);
                    toc.content = "<!--toc-->\n";
                    tokens.splice(i - 1, 3, toc);
                    i--;
                    continue;
                }
                const quote = quotes.at(-1);
                if (quote) {
                    const alert = quote.first && /^\[!(note|tip|important|warning|caution)\][ \t]*([^\n]*)/i.exec(token.content);
                    if (alert) {
                        const type = alert[1].toLowerCase();
                        quote.token.attrJoin("class", `alert ${type}`);
                        const title = md.utils.escapeHtml(alert[2] || ALERTS[type]);
                        const children = token.children;
                        const br = children.findIndex((c) => c.type === "softbreak" || c.type === "hardbreak");
                        children.splice(0, br < 0 ? children.length : br + 1);
                        const head = new state.Token("html_inline", "", 0);
                        head.content = `<strong class="alert-title">${title}</strong>`;
                        children.unshift(head);
                    }
                    quote.first = false;
                    const parts = [];
                    for (const [key, value] of token.content.matchAll(/\[(name|time)=([^\]]*)\]/g).map((m) => [m[1], m[2]])) {
                        parts.push(`<span class="${key}">${md.utils.escapeHtml(value.trim())}</span>`);
                    }
                    if (parts.length) { quote.by = parts.join(" "); strip(token, /\[(name|time)=[^\]]*\]/g); }
                    const color = COLOR.exec(token.content);
                    if (color) { quote.token.attrSet("style", `border-left-color:${color[1]}`); strip(token, new RegExp(COLOR, "g")); }
                } else if (item) {
                    const color = COLOR.exec(token.content);
                    if (color) { item.attrSet("style", `color:${color[1]}`); strip(token, new RegExp(COLOR, "g")); }
                }
                const first = token.children[0];
                const task = item && first?.type === "text" && /^\[([ xX])\]\s+/.exec(first.content);
                if (task && tokens[i - 2] === item) {
                    first.content = first.content.slice(task[0].length);
                    const box = new state.Token("html_inline", "", 0);
                    box.content = `<input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> `;
                    token.children.unshift(box);
                    item.attrJoin("class", "task");
                }
                secrets(state, token);
                mentions(state, token);
            } else if (token.type === "list_item_close") item = null;
        }
    });
}

function mentions(state, inline) {
    let links = 0;
    inline.children = inline.children.flatMap((child) => {
        if (child.type === "link_open") links++;
        if (child.type === "link_close") links--;
        if (links || child.type !== "text" || !child.content.includes("@")) return [child];
        return child.content.split(/(?<=^|[\s(])(@[A-Za-z][\w-]+)\b/).map((part, i) => {
            const token = new state.Token(i % 2 ? "html_inline" : "text", "", 0);
            token.content = i % 2 ? `<span class="mention">${part}</span>` : part;
            token.level = child.level;
            return token;
        });
    });
}

// « | » n'interrompt pas l'analyse en ligne de markdown-it : on découpe le texte après coup
function secrets(state, inline) {
    inline.children = inline.children.flatMap((child) => {
        if (child.type !== "text" || !child.content.includes("||")) return [child];
        return child.content.split(/\|\|([^|]+)\|\|/).map((part, i) => {
            const token = new state.Token(i % 2 ? "html_inline" : "text", "", 0);
            token.content = i % 2
                ? `<span class="secret" tabindex="0" role="button" aria-label="Texte masqué, cliquer pour afficher">${state.md.utils.escapeHtml(part)}</span>`
                : part;
            token.level = child.level;
            return token;
        });
    });
}
