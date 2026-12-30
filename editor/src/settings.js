// Réglages d'un document : nom du bouton sur le site et, pour un cours en ligne, son adresse.
const $ = (id) => document.getElementById(id);

export const WEB = /^https:\/\/[^\s"'<>]{3,500}$/;

export function setupSettings({ submit }) {
    const dialog = $("settings-dialog");
    let state = null;

    $("settings-form").addEventListener("submit", (event) => {
        event.preventDefault();
        const button = $("settings-button").value.trim();
        const url = $("settings-url").value.trim();
        if (state.link && !WEB.test(url)) {
            $("settings-error").textContent = "L'adresse doit commencer par https://";
            return;
        }
        const publish = event.submitter?.value !== "draft";
        submit({ ...state, button, url, publish });
    });
    $("settings-cancel").addEventListener("click", () => dialog.close());

    return {
        close: () => dialog.close(),
        open(data) {
            state = data;
            const { title, link, meta, entry, placeholder } = data;
            const draft = Boolean(meta.draft);
            $("settings-title").textContent = title;
            $("settings-button").value = meta.button ?? entry.button ?? "";
            $("settings-button").placeholder = placeholder;
            $("settings-link").hidden = !link;
            $("settings-url").value = link ? meta.url ?? entry.url ?? "" : "";
            $("settings-open").hidden = !WEB.test($("settings-url").value);
            $("settings-open").href = WEB.test($("settings-url").value) ? $("settings-url").value : "#";
            $("settings-error").textContent = "";
            $("settings-draft").hidden = !(draft && link);
            $("settings-save").textContent = draft && link ? "Publier" : "Enregistrer";
            dialog.showModal();
        },
    };
}
