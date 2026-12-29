import { Transformer, builtInPlugins } from "markmap-lib";
import { Markmap } from "markmap-view";
const transformer = new Transformer(builtInPlugins.filter((p) => !["katex", "hljs", "npmUrl"].includes(p.name)));
(window.studyDiagrams ||= {}).markmap = async (box, code) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "420");
    box.append(svg);
    Markmap.create(svg, { duration: 200 }, transformer.transform(code).root);
};
