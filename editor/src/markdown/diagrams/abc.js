import abcjs from "abcjs";
(window.studyDiagrams ||= {}).abc = async (box, code) => {
    const paper = document.createElement("div");
    box.append(paper);
    abcjs.renderAbc(paper, code, { responsive: "resize" });
};
