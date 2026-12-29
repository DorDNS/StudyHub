import mermaid from "mermaid";
let count = 0;
mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", suppressErrorRendering: true });
(window.studyDiagrams ||= {}).mermaid = async (box, code) => {
    box.innerHTML = (await mermaid.render(`mmd-${++count}`, code)).svg;
};
