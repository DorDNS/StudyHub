import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";

// Placé dans un shadow DOM : CodeMirror utilise alors des feuilles de style construites,
// ce qui évite d'autoriser les styles en ligne dans la politique de sécurité.
export function createEditor(host, onSave, onChange) {
    const root = host.attachShadow({ mode: "open" });
    let silent = false;
    const view = new EditorView({ root, parent: root });
    const theme = EditorView.theme({
        "&": { height: "100%", backgroundColor: "#fff", fontSize: "13px" },
        "&.cm-focused": { outline: "none" },
        ".cm-gutters": { backgroundColor: "#fff", border: "none", color: "#8a968f" },
        ".cm-scroller": { fontFamily: "'Azeret Mono', ui-monospace, Menlo, monospace", lineHeight: "1.7" },
    });

    return {
        // Nouveau document : l'historique d'annulation repart de zéro
        set(text, language, hint = "") {
            silent = true;
            view.setState(EditorState.create({
                doc: text,
                extensions: [
                    lineNumbers(), history(), drawSelection(), highlightActiveLine(), bracketMatching(),
                    highlightSelectionMatches(), search({ top: true }), EditorView.lineWrapping,
                    syntaxHighlighting(defaultHighlightStyle), language, placeholder(hint), theme,
                    EditorView.contentAttributes.of({ "aria-label": "Code source", spellcheck: "false" }),
                    EditorView.updateListener.of((u) => { if (u.docChanged && !silent) onChange(); }),
                    keymap.of([
                        { key: "Mod-s", run: () => { onSave(); return true; } },
                        ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab,
                    ]),
                ],
            }));
            silent = false;
        },
        get: () => view.state.doc.toString(),
        insert(text) {
            view.dispatch(view.state.replaceSelection(text));
            view.focus();
        },
        goToLine(number) {
            const line = view.state.doc.line(Math.min(Math.max(number, 1), view.state.doc.lines));
            view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
            view.focus();
        },
    };
}
