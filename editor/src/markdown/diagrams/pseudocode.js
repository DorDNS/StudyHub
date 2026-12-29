import pseudocode from "pseudocode";
import katex from "katex";
window.katex = katex;
(window.studyDiagrams ||= {}).pseudocode = async (box, code, options) => {
    pseudocode.render(code, box, { lineNumber: /=/.test(options) });
};
