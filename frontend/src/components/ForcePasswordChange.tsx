import { FormEvent, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { Button, Input, Label } from "./ui";

// Mostrada no lugar do painel quando a sessao foi aberta com a senha padrao antiga.
// O backend so libera as rotas /auth ate a senha ser trocada.
export function ForcePasswordChange() {
  const { user, changePassword, logout } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const currentPassword = String(form.get("currentPassword") ?? "");
    const newPassword = String(form.get("newPassword") ?? "");
    const confirm = String(form.get("confirm") ?? "");
    setError(null);
    if (newPassword !== confirm) {
      setError("A confirmação não bate com a nova senha.");
      return;
    }
    setSaving(true);
    try {
      await changePassword(currentPassword, newPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível trocar a senha");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-50 p-8">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold text-ink-950">Troque sua senha</h1>
        <p className="mt-1 text-sm text-ink-500">
          {user?.email} ainda usa a senha padrão, que já foi publicada. Escolha uma nova senha para continuar.
        </p>

        <form onSubmit={handleSubmit} className="mt-8 space-y-4">
          <div>
            <Label>Senha atual</Label>
            <Input name="currentPassword" type="password" autoComplete="current-password" required />
          </div>
          <div>
            <Label>Nova senha</Label>
            <Input name="newPassword" type="password" autoComplete="new-password" minLength={8} required />
          </div>
          <div>
            <Label>Confirme a nova senha</Label>
            <Input name="confirm" type="password" autoComplete="new-password" minLength={8} required />
          </div>

          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

          <Button type="submit" loading={saving} className="w-full">
            Salvar nova senha
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={logout}>
            Sair
          </Button>
        </form>
      </div>
    </div>
  );
}
