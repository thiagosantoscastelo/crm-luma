import { describe, expect, it } from "vitest";
import { pickImageModel } from "../social/artRenderer";

describe("pickImageModel", () => {
  it("escolhe o gpt-image estavel mais recente, ignorando variantes e datados", () => {
    const ids = ["gpt-image-2", "gpt-image-2-2026-04-21", "gpt-image-2.6-flare", "gpt-4o", "dall-e-3"];
    expect(pickImageModel(ids, "gpt-image-1")).toBe("gpt-image-2");
    expect(pickImageModel(["gpt-image-2", "gpt-image-2.1"], "x")).toBe("gpt-image-2.1");
  });
  it("retorna null sem candidato ou quando so resta o modelo excluido", () => {
    expect(pickImageModel(["gpt-4o"], "gpt-image-1")).toBeNull();
    expect(pickImageModel(["gpt-image-2"], "gpt-image-2")).toBeNull();
  });
});

describe("buildImagePrompt", () => {
  it("aplica o estilo escolhido e mantem a regra de imagem sem texto", async () => {
    const { buildImagePrompt, normalizeImageStyle } = await import("../social/artRenderer");
    const pixar = buildImagePrompt("cachorro feliz", "ANIMATION_3D");
    expect(pixar).toContain("ilustração 3D");
    expect(pixar).toContain("NÃO deve conter nenhum texto");
    expect(pixar).not.toMatch(/disney|pixar/i);
    expect(buildImagePrompt("x", "REALISTIC")).toContain("ultrarrealista");
    expect(buildImagePrompt("x", "PROFESSIONAL")).toContain("Fotografia/ilustração profissional");
    expect(normalizeImageStyle(null)).toBe("PROFESSIONAL");
    expect(normalizeImageStyle("REALISTIC")).toBe("REALISTIC");
    expect(normalizeImageStyle("lixo")).toBe("PROFESSIONAL");
  });
});
