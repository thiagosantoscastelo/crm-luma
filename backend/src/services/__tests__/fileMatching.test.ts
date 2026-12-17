import { describe, it, expect } from "vitest";
import { rankFilesForMessage, reconcileAttachments } from "../fileMatching";

// Arquivos como estao cadastrados em producao (inclusive com o nome corrompido no upload antigo)
const files = [
  { id: "carencia", fileName: "Carência.jpg", description: "Período de carência" },
  { id: "plus", fileName: "Plano Plus.jpg", description: "Cobertura do plano plus" },
  { id: "prime", fileName: "Plano Prime.jpg", description: "Cobertura do plano prime" },
  { id: "video", fileName: "Vídeo Anúncio.mp4", description: "Como funciona o plano" },
  {
    id: "valores",
    fileName: "Cópia de Plano Pet (5).jpg",
    description: "Quando quiserem saber o valor do plano ou a diferença entre eles, envie esse arquivo.",
  },
];

describe("escolha de arquivo pela pergunta", () => {
  it("ignora acentos: carencia combina com Carência", () => {
    expect(rankFilesForMessage("Qual a carencia?", files)[0].file.id).toBe("carencia");
    expect(rankFilesForMessage("Qual a CARÊNCIA???", files)[0].file.id).toBe("carencia");
  });

  it("pergunta de valor combina com a tabela de valores", () => {
    expect(rankFilesForMessage("quanto é o valor?", files)[0].file.id).toBe("valores");
  });

  it("palavras genericas como plano nao combinam com nada", () => {
    expect(rankFilesForMessage("Oi, quero um plano", files)).toEqual([]);
  });

  it("troca o arquivo errado escolhido pela IA pelo que combina", () => {
    expect(reconcileAttachments(["video"], "Qual a carência?", files)).toEqual(["carencia"]);
  });

  it("adiciona o arquivo quando a IA nao anexou nada", () => {
    expect(reconcileAttachments([], "tem carência?", files)).toEqual(["carencia"]);
  });

  it("mantem a escolha da IA quando nada combina", () => {
    expect(reconcileAttachments(["video"], "Como funciona?", files)).toEqual(["video"]);
    expect(reconcileAttachments([], "Oi", files)).toEqual([]);
  });

  it("mantem a escolha da IA quando ela ja combina", () => {
    expect(reconcileAttachments(["plus", "prime"], "qual a cobertura do plus e do prime?", files)).toEqual(["plus", "prime"]);
  });
});
