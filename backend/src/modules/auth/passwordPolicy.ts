// Regras de senha do painel.
// A senha padrao antiga do administrador ficou publicada no README e no seed.
// Aqui guardamos so o SHA-256 dela (nunca o texto), para reconhecer quem ainda a usa
// e exigir a troca antes de liberar o painel.
import crypto from "node:crypto";

const LEGACY_DEFAULT_PASSWORD_SHA256 = "6cf14d53da1e27e7782c3606cef876a7581b4f83eb1f7869b6cf340a88657e67";

export const MIN_PASSWORD_LENGTH = 8;

export function isLegacyDefaultPassword(password: string): boolean {
  const digest = crypto.createHash("sha256").update(password, "utf8").digest();
  return crypto.timingSafeEqual(digest, Buffer.from(LEGACY_DEFAULT_PASSWORD_SHA256, "hex"));
}

// Devolve a mensagem de erro, ou null se a nova senha pode ser usada.
export function newPasswordProblem(password: string, minLength = MIN_PASSWORD_LENGTH): string | null {
  if (password.length < minLength) return `A senha precisa ter pelo menos ${minLength} caracteres.`;
  if (isLegacyDefaultPassword(password)) return "Essa senha era a senha padrão publicada. Escolha outra.";
  return null;
}

// Senha aleatoria forte para o primeiro administrador (seed), quando nenhuma for informada.
export function generateRandomPassword(bytes = 18): string {
  return crypto.randomBytes(bytes).toString("base64url");
}
