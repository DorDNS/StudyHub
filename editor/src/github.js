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
export async function snapshot(id, branch = BRANCH) {
    const ref = await api(`/git/ref/heads/${branch}`);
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
    const all = Object.fromEntries(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));
    return { head: ref.object.sha, baseTree: commit.tree.sha, files, docs, all };
}

const cache = new Map(); // un blob git ne change jamais : lu une seule fois
export async function readBytes(sha) {
    if (!cache.has(sha)) {
        const { content } = await api(`/git/blobs/${sha}`);
        cache.set(sha, Uint8Array.from(atob(content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
    }
    return cache.get(sha);
}
export const readBlob = async (sha) => new TextDecoder().decode(await readBytes(sha));

// Un seul commit pour tous les changements. Chaque changement : {path, base64} ou {path, sha} (sha null = suppression)
async function makeCommit(state, changes, message) {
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
    return (await api("/git/commits", {
        method: "POST", body: { message, tree: newTree.sha, parents: [state.head] },
    })).sha;
}

export async function commit(state, changes, message) {
    const sha = await makeCommit(state, changes, message);
    // force: false refuse d'écraser un commit fait entre-temps
    await api(`/git/refs/heads/${BRANCH}`, { method: "PATCH", body: { sha, force: false } });
}

// Branche jetable « preview » : repart de la version actuelle à chaque demande, sans rien publier
export async function commitPreview(state, changes, message) {
    const sha = await makeCommit(state, changes, message);
    try {
        await api("/git/refs/heads/preview", { method: "PATCH", body: { sha, force: true } });
    } catch (error) {
        if (error.status !== 404 && error.status !== 422) throw error;
        await api("/git/refs", { method: "POST", body: { ref: "refs/heads/preview", sha } });
    }
}
