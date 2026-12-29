import Raphael from "raphael";
import flowchart from "flowchart.js";
window.Raphael = Raphael;
(window.studyDiagrams ||= {}).flow = async (box, code) => {
    flowchart.parse(code).drawSVG(box, { "line-width": 1.5, "font-size": 14, "font-family": "sans-serif", "yes-text": "oui", "no-text": "non" });
};
