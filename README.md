# CRM Luma Benefícios

CRM conversacional para a Luma Benefícios (corretora de seguros): atendimento via WhatsApp centralizado, funil de vendas, automações, follow-ups, mensagens agendadas e lembretes de cobrança recorrente.

## Stack

- **Backend**: Node.js + TypeScript + Express + Prisma (PostgreSQL) + BullMQ (Redis)
- **Frontend**: React + Vite + TypeScript + Tailwind CSS
- **WhatsApp**: Evolution API (self-hosted, referenciada via variáveis de ambiente)
- **IA**: provedor configurável pelo painel (OpenAI, Anthropic ou qualquer API REST compatível), chave de API armazenada criptografada no banco
- **Autenticação**: JWT com papéis `ADMIN` / `ATENDENTE`

## Estrutura

```
backend/    API REST, workers (BullMQ) e schema Prisma
frontend/   Aplicação React (SPA)
docker-compose.yml   Orquestra backend, worker, redis e frontend na VPS
```

O PostgreSQL e a Evolution API **já existem na VPS do cliente** e não são criados pelo `docker-compose.yml` — apenas referenciados via variáveis de ambiente.

## Configuração local

### 1. Backend

```bash
cd backend
cp .env.example .env   # preencha com os valores reais (nunca commite o .env)
npm install
npx prisma migrate dev   # cria as tabelas no Postgres configurado em DATABASE_URL
npm run seed              # cria plano padrão, etapas de funil e usuário admin inicial
npm run dev                # API em http://localhost:3333
```

Em outro terminal, para rodar os workers (follow-ups, mensagens agendadas, lembretes de cobrança):

```bash
cd backend
npm run worker
```

Variáveis obrigatórias em `backend/.env` (veja `backend/.env.example`):

| Variável | Descrição |
|---|---|
| `DATABASE_URL` | Connection string do Postgres já existente na VPS |
| `REDIS_URL` | Redis usado pelas filas (BullMQ) |
| `JWT_SECRET` | Segredo para assinatura dos tokens |
| `ENCRYPTION_KEY` | Chave hex de 32 bytes para criptografar a API key de IA no banco (`openssl rand -hex 32`) |
| `EVOLUTION_API_URL` / `EVOLUTION_API_KEY` / `EVOLUTION_INSTANCE_NAME` | Credenciais da Evolution API já hospedada na VPS |
| `APP_BASE_URL` | URL pública desta aplicação |
| `CORS_ORIGIN` | Origem(ns) do frontend permitidas pelo CORS |

A configuração do provedor de IA (OpenAI, Anthropic ou outro) é feita **pela tela de Configurações do painel**, não por variável de ambiente.

### 2. Frontend

```bash
cd frontend
cp .env.example .env   # ajuste VITE_API_URL se necessário
npm install
npm run dev             # http://localhost:5173
```

O seed cria o primeiro administrador com o e-mail de `SEED_ADMIN_EMAIL` (padrão `admin@lumabeneficios.com.br`) e a senha de `SEED_ADMIN_PASSWORD`. Sem essa variável, ele gera uma senha aleatória e a mostra uma única vez no log. Não existe senha padrão fixa. Quem entrar com a senha padrão antiga, publicada em versões anteriores deste README, só consegue trocar a senha antes de usar o painel.

## Webhook da Evolution API

O endpoint é único para todas as instâncias:

```
POST {APP_BASE_URL}/webhooks/evolution
```

Ele processa eventos de mensagem recebida (`messages.upsert`), atualização de status de entrega (`messages.update`) e atualização de conexão (`connection.update`), disparando automaticamente o motor de automações e cancelando follow-ups pendentes quando o cliente responde. A instância é identificada pelo campo `instance` do payload da Evolution API.

**Configuração automática por instância**: ao cadastrar uma instância em Configurações → WhatsApp → "Instâncias por módulo", o backend chama a Evolution API (`POST /webhook/set/:instance`) para apontar o webhook dela pra essa URL automaticamente — sem isso, mensagens dessa instância nunca chegam ao sistema. Se isso falhar (ou a instância reconectar e "esquecer" a configuração), use o botão "Configurar webhook" no card da instância (ou, para a instância padrão via `.env`, o mesmo botão na aba WhatsApp) para reconfigurar manualmente.

## LUMA SOCIAL AI (agente de marketing)

Área exclusiva para administradores em **LUMA SOCIAL AI** no menu. O agente pesquisa, planeja, cria e pede aprovação todos os dias. **Nada é publicado sem aprovação expressa de um administrador no painel** — silêncio, ausência de resposta ou respostas pelo WhatsApp nunca publicam.

### Fluxo diário (fila `social-ai`, no `worker`)

1. **Pesquisa** — datas comemorativas (lista interna), dúvidas reais dos clientes (mensagens recebidas no CRM, anonimizadas) e pesquisa web nativa do provedor de IA (OpenAI ou Anthropic). Só ficam itens com URL retornada pela ferramenta de busca; o resto é descartado.
2. **Calendário** — mantém os próximos N dias com uma pauta por dia, alternando funeral/pet, sem repetir pilar ou assunto, com limite de ofertas por semana (regras em `services/social/editorial.ts`, cobertas por testes). Pautas ainda não produzidas e não tocadas por humanos são revistas a cada rodada.
3. **Criação** — legenda, CTA, hashtags, textos da arte, justificativa e roteiro (Reels). Uma segunda chamada revisa ortografia e aponta afirmações sem fonte, preços fora do catálogo de Serviços, depoimentos inventados etc. A imagem de fundo é gerada **sem texto** (OpenAI Images, chave auxiliar) e o texto revisado é aplicado com as cores/fonte/logo da marca.
4. **Aprovação** — a peça fica em "Aguardando aprovação" e o aprovador recebe aviso por WhatsApp com prévia e link. No painel: **Aprovar e publicar** (com confirmação expressa), **Solicitar alterações** (o agente refaz e submete de novo) ou **Reprovar**.
5. **Publicação** — job agendado para o horário aprovado. Antes de chamar a Meta, `approvalGate.ts` confere de novo: status aprovado, aprovador registrado e **versão aprovada = versão atual** (qualquer edição exige nova aprovação). Publicação idempotente por conta/versão, com recuperação de tentativas interrompidas, bloqueio de conteúdo idêntico e novas tentativas para erros temporários.

### Configuração

- **IA**: usa as IAs de Configurações → IA (escolha qual no LUMA SOCIAL AI → Configurações). Para imagens, cadastre a chave OpenAI auxiliar.
- **Contas**: LUMA SOCIAL AI → Configurações → Contas oficiais. Cole um token de acesso da Meta (de preferência com App ID + App Secret, para obter token de Página sem expiração). Permissões: `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. O Instagram precisa ser profissional e vinculado à Página.
- **`APP_BASE_URL`** precisa ser **https público**: a Meta baixa as artes de `{APP_BASE_URL}/uploads/...`. Se houver proxy reverso na frente do backend, libere uploads de até 300 MB (vídeos de Reels).
- **`PANEL_URL`** (opcional): URL do frontend usada no link do aviso de aprovação.
- **Fontes**: a imagem Docker instala DejaVu; para a fonte oficial, coloque os `.ttf` em `backend/assets/fonts/` e informe o nome da fonte nas Configurações.
- **Reels**: o agente cria roteiro e capa; a equipe grava e anexa o vídeo antes de aprovar.

## Conector do Claude (MCP) e aviso de adesão

O backend expõe um servidor MCP em `{APP_BASE_URL}/mcp`, para o Claude trabalhar como closer de vendas no CRM: ler as conversas da IA, mover leads no funil, colocar quem parou de responder em follow-up e acompanhar adesões. O acesso é por login OAuth com um **usuário do próprio CRM**: a senha é digitada na tela do CRM, nunca no chat.

Ferramentas: `listar_etapas_funil`, `buscar_clientes`, `listar_conversas`, `ler_conversa`, `leads_sem_resposta`, `listar_followups`, `mover_lead_etapa`, `colocar_em_followup` (envia o 1º passo do follow-up pelo WhatsApp) e `adesoes_recentes`. Nenhuma ferramenta apaga dados, envia mensagem livre ou mexe em configurações. Toda mudança fica no histórico (audit log) com `via: claude_mcp`.

### Como ligar

1. Atualize a VPS com esta versão (`git pull`, `docker compose build`, `docker compose up -d`). Não há migração de banco.
2. No painel, em **Usuários**, crie um usuário só para o Claude (ex.: `claude@lumabeneficios.com.br`), com papel **Atendente** e uma senha forte.
3. No Claude, em **Configurações → Conectores → Adicionar conector personalizado**, informe o endereço `{APP_BASE_URL}/mcp` (o mesmo `APP_BASE_URL` do `.env`, em https).
4. Ao conectar, abre a tela de login do CRM: entre com o usuário do Claude.

Para cortar o acesso: desative o usuário do Claude ou troque a senha dele (isso derruba a conexão na hora).

### Aviso de adesão por WhatsApp

Com `SIGNUP_ALERT_PHONE` preenchido no `backend/.env` (um ou mais números com DDI e DDD, separados por vírgula), o CRM manda uma mensagem pela instância de **Atendimento** sempre que um vínculo cliente ↔ plano passa a **ATIVO** (cadastro novo já ativo, ou alteração para ativo).

## Deploy (Docker Compose na VPS)

```bash
cp backend/.env.example backend/.env   # preencha com os valores de produção
docker compose build
docker compose up -d
docker compose exec backend npx prisma migrate deploy
docker compose exec backend npm run seed   # opcional, apenas no primeiro deploy
```

Serviços subidos pelo compose:

- `backend` — API REST (porta 3333)
- `worker` — processa as filas de follow-up, mensagens agendadas e lembretes de cobrança
- `redis` — fila/cache (BullMQ)
- `frontend` — SPA servida via Nginx (porta 8080)

O Postgres e a Evolution API continuam rodando fora do compose, na VPS do cliente.

## Segurança

- A chave de API de IA é armazenada **criptografada** (AES-256-GCM) no banco e nunca é retornada em texto puro pela API — apenas uma versão mascarada.
- Nunca commite arquivos `.env`. Use sempre `.env.example` como referência.
- Falhas de envio pela Evolution API ficam visíveis nas mensagens/lembretes correspondentes (não silenciosas).
