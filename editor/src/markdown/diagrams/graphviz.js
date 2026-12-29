import { instance } from "@viz-js/viz";
let viz;
(window.studyDiagrams ||= {}).graphviz = async (box, code) => {
    viz ||= await instance();
    box.append(viz.renderSVGElement(code));
};
