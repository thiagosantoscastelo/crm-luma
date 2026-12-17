// Liga a pergunta do cliente aos arquivos para envio pelo nome/descricao, ignorando acentos e
// caracteres especiais ("Qual a carencia?" combina com "Carência.jpg"). Serve de reforco para a IA,
// que as vezes escolhe o arquivo errado (ou nenhum) quando a conversa ja tem historico.

export interface MatchableFile {
  id: string;
  fileName: string;
  description: string;
}

const STOPWORDS = new Set([
  "para", "como", "qual", "quais", "quanto", "quando", "onde", "sobre", "esse", "essa", "este", "esta", "isso",
  "voce", "voces", "cliente", "clientes", "envie", "enviar", "arquivo", "arquivos", "quiserem", "quiser", "saber",
  "entre", "eles", "elas", "pelo", "pela", "mais", "muito", "tem", "temos", "fazer", "favor", "obrigado", "obrigada",
  "copia", "jpeg", "mp4", "pdf", "png", "webp",
]);

export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokens(text: string): string[] {
  return normalizeText(text)
    .split(" ")
    .filter((t) => t.length >= 4 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  // plural/singular e variacoes simples: "carencias" ~ "carencia", "coberturas" ~ "cobertura"
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.startsWith(short) && long.length - short.length <= 2;
}

/**
 * Pontua cada arquivo pela quantidade de palavras da mensagem que aparecem no nome/descricao dele.
 * Palavras presentes em mais da metade dos arquivos (ex.: "plano") nao distinguem nada e sao ignoradas.
 */
export function rankFilesForMessage<T extends MatchableFile>(message: string | null | undefined, files: T[]): Array<{ file: T; score: number }> {
  if (!message || files.length === 0) return [];
  const fileTokens = files.map((f) => new Set(tokens(`${f.fileName.replace(/\.[a-z0-9]+$/i, "")} ${f.description}`)));
  const messageTokens = Array.from(new Set(tokens(message)));
  const maxShare = files.length > 1 ? files.length / 2 : 1;

  return files
    .map((file, i) => {
      let score = 0;
      for (const word of messageTokens) {
        const inFile = Array.from(fileTokens[i]).some((t) => sameWord(t, word));
        if (!inFile) continue;
        const spread = fileTokens.filter((set) => Array.from(set).some((t) => sameWord(t, word))).length;
        if (spread <= maxShare) score += 1;
      }
      return { file, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

/**
 * Ajusta os anexos escolhidos pela IA: se a mensagem combina com algum arquivo e a IA nao escolheu
 * nenhum que combine, usa o(s) de maior pontuacao. Anexos que combinam continuam como estao.
 */
export function reconcileAttachments<T extends MatchableFile>(
  chosenIds: string[],
  message: string | null | undefined,
  files: T[],
  max = 3
): string[] {
  const ranked = rankFilesForMessage(message, files);
  if (ranked.length === 0) return chosenIds;
  const matchingIds = new Set(ranked.map((r) => r.file.id));
  if (chosenIds.some((id) => matchingIds.has(id))) return chosenIds.filter((id) => matchingIds.has(id)).slice(0, max);
  const best = ranked[0].score;
  return ranked.filter((r) => r.score === best).slice(0, max).map((r) => r.file.id);
}
