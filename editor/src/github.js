// Accès au dépôt privé des sources par l'API GitHub
const API = "https://api.github.com";
const BRANCH = "main";
let config = null;

export const configure = (settings) => { config = settings; };

export async function api(path, options = {}) {
    const response = await fetch(`${API}/repos/${config.owner}/${config.repo}${path}`, {
        method: options.method || "GET",
        cache: "no-store",
        headers: {
            Authorization: `Bearer ${config.token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        const error = new Error(`GitHub ${response.status} : ${detail.message || response.statusText}`);
        error.status = response.status;
        throw error;
    }
    return response.json();
}

export function toBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

export const fromBase64 = (text) =>
    new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
export const encode = (text) => toBase64(new TextEncoder().encode(text));

// État courant du dépôt privé pour une fiche : { chemin relatif: sha }
export async function snapshot(id) {
    const ref = await api(`/git/ref/heads/${BRANCH}`);
    const commit = await api(`/git/commits/${ref.object.sha}`);
    const tree = await api(`/git/trees/${commit.tree.sha}?recursive=1`);
    if (tree.truncated) throw new Error("Le dépôt des sources est trop grand pour être lu en une fois.");
    const prefix = `docs/${id}/`;
    const files = {};
    const docs = tree.tree.filter((e) => e.type === "blob" && /^docs\/[^/]+\/doc\.json$/.test(e.path))
        .map((e) => ({ id: e.path.split("/")[1], sha: e.sha }));
    for (const entry of tree.tree) {
        if (entry.type === "blob" && entry.path.startsWith(prefix)) files[entry.path.slice(prefix.length)] = entry.sha;
    }
    return { head: ref.object.sha, baseTree: commit.tree.sha, files, docs };
}

export const readBlob = async (sha) => fromBase64((await api(`/git/blobs/${sha}`)).content);

// Un seul commit pour tous les changements. Chaque changement : {path, base64} ou {path, sha} (sha null = suppression)
export async function commit(state, changes, message) {
    const tree = [];
    for (const change of changes) {
        let sha = change.sha;
        if (change.base64 !== undefined) {
            sha = (await api("/git/blobs", {
                method: "POST", body: { content: change.base64, encoding: "base64" },
            })).sha;
        }
        tree.push({ path: change.path, mode: "100644", type: "blob", sha });
    }
    const newTree = await api("/git/trees", {
        method: "POST", body: { base_tree: state.baseTree, tree },
    });
    const newCommit = await api("/git/commits", {
        method: "POST", body: { message, tree: newTree.sha, parents: [state.head] },
    });
    // force: false refuse d'écraser un commit fait entre-temps
    await api(`/git/refs/heads/${BRANCH}`, {
        method: "PATCH", body: { sha: newCommit.sha, force: false },
    });
}

