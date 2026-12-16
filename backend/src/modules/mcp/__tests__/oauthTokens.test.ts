import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clientSecretFor,
  isAllowedRedirectUri,
  passwordFingerprint,
  signOAuthToken,
  verifyOAuthToken,
  verifyPkceS256,
} from "../oauthTokens";

const SECRET = "segredo-de-teste";

describe("tokens OAuth do conector", () => {
  it("assina e confere um token", () => {
    const token = signOAuthToken(SECRET, "access", { sub: "u1" }, 60);
    expect(verifyOAuthToken(SECRET, "access", token)?.sub).toBe("u1");
  });

  it("recusa token de outro tipo", () => {
    const token = signOAuthToken(SECRET, "refresh", { sub: "u1" }, 60);
    expect(verifyOAuthToken(SECRET, "access", token)).toBeNull();
  });

  it("recusa token adulterado ou com outro segredo", () => {
    const token = signOAuthToken(SECRET, "access", { sub: "u1" }, 60);
    const [data, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, "base64url").toString()), sub: "admin" })).toString("base64url");
    expect(verifyOAuthToken(SECRET, "access", `${forged}.${sig}`)).toBeNull();
    expect(verifyOAuthToken("outro-segredo", "access", token)).toBeNull();
  });

  it("recusa token expirado", () => {
    const token = signOAuthToken(SECRET, "code", { sub: "u1" }, 60, Date.now() - 120_000);
    expect(verifyOAuthToken(SECRET, "code", token)).toBeNull();
  });

  it("confere PKCE S256", () => {
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256(`${verifier}x`, challenge)).toBe(false);
    expect(verifyPkceS256("curto", challenge)).toBe(false);
  });

  it("aceita so enderecos de retorno seguros", () => {
    expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:6274/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://exemplo.com/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://claude.ai/cb#frag")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
  });

  it("deriva segredo de cliente e impressao de senha de forma estavel", () => {
    expect(clientSecretFor(SECRET, "c1")).toBe(clientSecretFor(SECRET, "c1"));
    expect(clientSecretFor(SECRET, "c1")).not.toBe(clientSecretFor(SECRET, "c2"));
    expect(passwordFingerprint("hash-a")).not.toBe(passwordFingerprint("hash-b"));
  });
});
