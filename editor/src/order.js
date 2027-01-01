// Ordre des modules dans un semestre (même règle que tools/build.py).
const UE_ORDER = ["math", "phy", "cs", "gf"]; // maths, physique, informatique, formation générale
const natural = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });
const rank = (category) => (UE_ORDER.includes(category) ? UE_ORDER.indexOf(category) : UE_ORDER.length);

// Les modules : { key, name, code, semester, fiche: { category } }
export const byDefault = (a, b) => rank(a.fiche.category) - rank(b.fiche.category)
    || Number(!a.code) - Number(!b.code)
    || natural.compare(a.code || "", b.code || "")
    || natural.compare(a.name, b.name);

const number = (semester) => Number(String(semester).replace(/\D/g, ""));

// manual : { "S7": [clés dans l'ordre choisi] } ; un module absent de la liste garde sa place naturelle
export function arrange(modules, manual) {
    const semesters = [...new Set(modules.map((m) => m.semester))].sort((a, b) => number(a) - number(b));
    return semesters.flatMap((semester) => {
        const sorted = modules.filter((m) => m.semester === semester).sort(byDefault);
        const listed = [...new Set(manual[semester] || [])].map((key) => sorted.find((m) => m.key === key)).filter(Boolean);
        if (!listed.length) return sorted;
        for (const module of sorted.filter((m) => !listed.includes(m))) {
            const index = listed.findIndex((other) => byDefault(other, module) > 0);
            listed.splice(index < 0 ? listed.length : index, 0, module);
        }
        return listed;
    });
}
