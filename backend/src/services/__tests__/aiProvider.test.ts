import { describe, expect, it } from "vitest";
import { anthropicModelOptions } from "../aiProvider";

describe("anthropicModelOptions", () => {
  it("mantem tool_choice forcado e temperature nos modelos antigos", () => {
    for (const model of ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5", "claude-3-5-sonnet-latest"]) {
      expect(anthropicModelOptions(model)).toEqual({ forcedToolChoice: true, temperature: true });
    }
  });

  it("remove temperature (mas mantem tool forcado) em Opus 4.7/4.8/5 e Sonnet 5", () => {
    for (const model of ["claude-opus-4-7", "claude-opus-4-8", "claude-opus-5", "claude-sonnet-5", "claude-haiku-5-5"]) {
      expect(anthropicModelOptions(model)).toEqual({ forcedToolChoice: true, temperature: false });
    }
  });

  it("remove tool_choice forcado e temperature nos modelos mais novos", () => {
    for (const model of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-fable-5-2", "claude-mythos-5-2"]) {
      expect(anthropicModelOptions(model)).toEqual({ forcedToolChoice: false, temperature: false });
    }
  });
});
