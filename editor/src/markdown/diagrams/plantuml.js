// PlantUML n'existe pas en JavaScript : le schéma est dessiné par le serveur public plantuml.com (comme sur HackMD)
import encoder from "plantuml-encoder";
(window.studyDiagrams ||= {}).plantuml = async (box, code) => {
    const image = document.createElement("img");
    image.alt = "Diagramme PlantUML";
    image.referrerPolicy = "no-referrer";
    image.src = "https://www.plantuml.com/plantuml/svg/" + encoder.encode(code);
    box.append(image);
};
