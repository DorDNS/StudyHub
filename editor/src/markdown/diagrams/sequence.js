// Syntaxe « sequence » (js-sequence-diagrams) traduite vers Mermaid
import mermaid from "mermaid";
let count = 0;
mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", suppressErrorRendering: true });
const ARROWS = { "->": "->>", "-->": "-->>", "->>": "-)", "-->>": "--)" };
(window.studyDiagrams ||= {}).sequence = async (box, code) => {
    const names = new Map();
    const id = (name) => {
        const key = name.trim();
        if (!names.has(key)) names.set(key, `p${names.size}`);
        return names.get(key);
    };
    const clean = (text) => text.replace(/;/g, ",").replace(/#/g, "n°").replace(/\\n/g, "<br/>").trim() || " ";
    const lines = [];
    for (const raw of code.split("\n")) {
        const line = raw.trim();
        let match;
        if (!line || line.startsWith("#")) continue;
        if ((match = /^title\s*:\s*(.*)$/i.exec(line))) lines.unshift(`title ${clean(match[1])}`);
        else if ((match = /^participant\s+(.*?)(?:\s+as\s+(\S+))?$/i.exec(line))) {
            const key = match[2] || match[1];
            lines.push(`participant ${id(key)} as ${clean(match[1])}`);
        } else if ((match = /^note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line))) {
            lines.push(`Note ${match[1]} ${match[2].split(",").map(id).join(",")}: ${clean(match[3])}`);
        } else if ((match = /^(.+?)\s*(-->>|->>|-->|->)\s*(.+?)\s*:\s*(.*)$/.exec(line))) {
            lines.push(`${id(match[1])}${ARROWS[match[2]]}${id(match[3])}: ${clean(match[4])}`);
        } else throw new Error(`ligne non reconnue « ${line} »`);
    }
    const declared = [...names].filter(([, p]) => !lines.some((l) => l.startsWith(`participant ${p} `)))
        .map(([name, p]) => `participant ${p} as ${clean(name)}`);
    const title = lines[0]?.startsWith("title ") ? [lines.shift()] : [];
    const source = ["sequenceDiagram", ...title, ...declared, ...lines].join("\n");
    box.innerHTML = (await mermaid.render(`seq-${++count}`, source)).svg;
};
