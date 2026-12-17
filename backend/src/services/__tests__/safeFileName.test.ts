import { describe, it, expect } from "vitest";
import { fixUploadedFileName, toSafeFileName, whatsAppFileName } from "../mediaStorage";

describe("nomes de arquivo", () => {
  it("corrige nome com acento corrompido pelo upload", () => {
    expect(fixUploadedFileName("CarÃªncia.jpg")).toBe("Carência.jpg");
    expect(fixUploadedFileName("Período.jpg")).toBe("Período.jpg");
    expect(fixUploadedFileName("Plano Plus.jpg")).toBe("Plano Plus.jpg");
  });

  it("remove acentos e caracteres especiais para o WhatsApp", () => {
    expect(toSafeFileName("CÃ³pia de Plano Pet (5).jpg")).toBe("Copia de Plano Pet (5).jpg");
    expect(toSafeFileName("VÃ­deo AnÃºncio.mp4")).toBe("Video Anuncio.mp4");
    expect(toSafeFileName("Ação #1 – ç@!.pdf")).toBe("Acao 1 c.pdf");
    expect(toSafeFileName("###")).toBe("arquivo");
  });

  it("completa a extensao pelo tipo do arquivo", () => {
    expect(whatsAppFileName("Carência", "image/jpeg")).toBe("Carencia.jpg");
    expect(whatsAppFileName("Vídeo de como funciona o plano", "video/mp4")).toBe("Video de como funciona o plano.mp4");
    expect(whatsAppFileName("Plano Plus.jpg", "image/jpeg")).toBe("Plano Plus.jpg");
    expect(whatsAppFileName("Tabela.pdf", "application/pdf")).toBe("Tabela.pdf");
    expect(whatsAppFileName("Proposta", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("Proposta.docx");
    expect(whatsAppFileName("video.mov")).toBe("video.mov");
  });
});
