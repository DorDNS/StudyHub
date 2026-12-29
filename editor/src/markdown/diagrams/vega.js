import * as vega from "vega";
import { compile } from "vega-lite";
import { expressionInterpreter } from "vega-interpreter";
(window.studyDiagrams ||= {}).vega = async (box, code) => {
    const spec = JSON.parse(code);
    const full = String(spec.$schema || "").includes("/vega/") || spec.marks ? spec : compile(spec).spec;
    // Interpréteur d'expressions : Vega n'a pas besoin d'évaluer de code
    const view = new vega.View(vega.parse(full, null, { ast: true }), { renderer: "svg", expr: expressionInterpreter });
    await view.initialize(box).runAsync();
};
