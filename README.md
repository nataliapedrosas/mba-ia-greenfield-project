# StreamTube — Plataforma de Compartilhamento de Vídeos

Projeto da disciplina **Desenvolvimento de Aplicações de IA** do MBA de Engenharia de Software com IA da [Full Cycle](https://fullcycle.com.br).

Este é um projeto greenfield desenvolvido para demonstrar como construir uma aplicação do zero utilizando IA de forma adequada no processo de desenvolvimento.

## Professor

<a href="https://github.com/argentinaluiz">
    <img src="https://avatars.githubusercontent.com/u/4926329?v=4?s=100" width="100px;" alt=""/>
    <br />
    <sub>
        <b>Luiz Carlos</b>
    </sub>
</a>

---

## Quadro Branco

- [Quadro Branco](./whiteboard.svg)

---

## 🎨 Design System (Figma)

- [FC Tube.fig](./FC%20Tube.fig) — arquivo-fonte do **design system** do projeto no Figma.
- [FC Tube sem padrão.fig](./FC%20Tube%20sem%20padr%C3%A3o.fig) — arquivo-fonte puro, sem tokens, cores, tipografia e espaçamento.

Contém os fundamentos visuais do StreamTube — tokens (cores, tipografia, espaçamento, raios), componentes e as telas da plataforma. É a referência de design para a implementação do frontend: os componentes em `next-frontend/components/ui` (shadcn) e os tokens em `next-frontend/app/globals.css` derivam deste arquivo. Abra-o no Figma (`Arquivo → Importar`) para consultar especificações e estados visuais.

---

## 📋 Pré-requisitos

- Docker e Docker Compose
- Node.js v25+ (para rodar os testes E2E do Playwright no host)
- npm

## 🏗️ Arquitetura

O projeto é um monorepo baseado em containers Docker. Cada subprojeto sobe sua própria stack via `docker compose`.

- **Frontend** (Next.js 16, App Router + React Server Components) — interface da plataforma. Segue o **modelo BFF**: o navegador nunca chama a API NestJS diretamente; todo tráfego passa por Route Handlers same-origin em `app/api/**`, que fazem proxy server-side para a API.
- **API** (NestJS 11) — regras de negócio, autenticação (JWT + refresh token rotation), upload e entrega de vídeos (URLs assinadas), publicação de jobs na fila, envio de e-mails e acesso ao banco.
- **Database** (PostgreSQL 17) — usuários, canais, tokens de autenticação e vídeos.
- **Email Service** (Mailpit) — captura os e-mails transacionais (confirmação de conta e recuperação de senha) em uma UI local.
- **Video Worker** (Node.js + FFmpeg) — consome a fila, lê os metadados do vídeo e gera a thumbnail; não expõe HTTP.
- **Object Storage** (MinIO, compatível com S3) — arquivos de vídeo e thumbnails. O cliente envia e lê os bytes dos vídeos direto no storage, por URL assinada; eles não passam pela API.
- **Message Queue** (Redis 8 + BullMQ) — fila de processamento de vídeos.

O frontend ainda não tem telas de vídeo: upload, streaming e download existem apenas no backend.

O diagrama de arquitetura completo (C4) está em `docs/diagrams/software-arch.mermaid`.

## 🚀 Como rodar

Os dois subprojetos têm stacks Docker **separadas**. Suba primeiro o backend, rode as migrations e depois o frontend.

### 1. Backend (NestJS + Worker + PostgreSQL + Mailpit + Redis + MinIO)

```bash
cd nestjs-project

# Cria o .env a partir do exemplo (apenas na primeira vez; sobrescreve um .env existente)
cp .env.example .env

# Sobe os containers: API, worker, banco, Mailpit, Redis e MinIO
docker compose up -d

# Instala dependências (apenas na primeira vez)
docker compose exec nestjs-api npm install

# Cria o schema do banco (obrigatório — synchronize está desabilitado)
docker compose exec nestjs-api npm run migration:run

# Sobe o servidor de desenvolvimento em watch mode
docker compose exec -d nestjs-api npm run start:dev
```

No PowerShell, o comando para criar o `.env` é:

```powershell
Copy-Item .env.example .env
```

O container `nestjs-api` fica ocioso até o `start:dev`. Já o worker (`nestjs-worker`) sobe sozinho: enquanto as dependências não estão instaladas, ele reinicia, e pode levar alguns minutos para ficar pronto, mesmo que o container apareça como `running`. Para conferir, acompanhe os logs até aparecer `Connected to Redis (queue "video-processing")`:

```bash
docker compose logs -f nestjs-worker
```

O worker não tem watch mode: depois de alterar um código que ele usa, rode `docker compose restart nestjs-worker`.

Serviços disponíveis:

| Serviço | URL / Porta |
|---------|-------------|
| API NestJS | http://localhost:3000 |
| PostgreSQL | `localhost:5432` (db/user/senha: `streamtube`) |
| Mailpit (UI de e-mails) | http://localhost:8025 |
| Mailpit (SMTP) | `localhost:1025` |
| MinIO (API S3) | http://localhost:9000 (credenciais: `STORAGE_ACCESS_KEY` e `STORAGE_SECRET_KEY` do `.env`) |
| Redis | sem porta publicada (acessível só pela rede do Compose) |
| Worker de vídeo | sem porta publicada |
| Swagger (opcional) | http://localhost:3000/api/docs — habilite com `SWAGGER_ENABLED=true` |

### 2. Frontend (Next.js)

Antes de subir o container, crie o arquivo `next-frontend/.env.local` com as duas variáveis obrigatórias (validadas em `next-frontend/lib/env.ts`):

```dotenv
# URL do backend, vista de dentro do container do frontend
API_URL=http://host.docker.internal:3000
# Protege a sessão (iron-session); mínimo de 32 caracteres. Troque este exemplo por um valor seu
SESSION_PASSWORD=exemplo-inseguro-troque-por-um-valor-seu
```

```bash
cd next-frontend

docker compose up -d
docker compose exec next-frontend npm install        # apenas na primeira vez
docker compose exec -d next-frontend npm run dev
```

A aplicação ficará disponível em **http://localhost:3001**.

> As stacks são separadas, então o frontend acessa o backend via `host.docker.internal:3000` (configurado em `next-frontend/.env.local` e no `extra_hosts` do compose).

## 🧪 Testes

### Backend (Jest)

```bash
cd nestjs-project
docker compose exec nestjs-api npm test               # unitários + integração
docker compose exec nestjs-api npm run test:e2e       # end-to-end (HTTP via supertest)
docker compose exec nestjs-api npm run test:cov       # cobertura
```

Sufixos: `*.spec.ts` (unitário), `*.integration-spec.ts` (integração com banco real), `*.e2e-spec.ts` (end-to-end). Testes de integração/e2e rodam com `--runInBand`.

### Frontend (Vitest + Playwright)

```bash
cd next-frontend
docker compose exec next-frontend npm test            # unitários + integração (Vitest + MSW)
npx playwright test                                   # end-to-end (no host, com dev server em MSW_ENABLED=true)
```

Sufixos: `*.test.ts(x)` (unitário), `*.integration.test.ts(x)` (Route Handlers com MSW), `*.e2e-spec.ts` (Playwright). MSW intercepta as chamadas à API NestJS — os testes nunca batem no backend real.

## ✅ Funcionalidades implementadas

**Fase 01 — Configuração base** e **Fase 02 — Autenticação** estão concluídas (backend + frontend). **Fase 03 — Upload e Processamento de Vídeos** está concluída no backend.

### Autenticação (Fase 02)

Fluxo completo de **cadastro → confirmação por e-mail → login → recuperação de senha**, com canal criado automaticamente para cada usuário (a partir do prefixo do e-mail).

Endpoints da API (`nestjs-project`):

| Método & Rota | Descrição |
|---------------|-----------|
| `POST /auth/register` | Cadastro de usuário (cria usuário + canal) |
| `GET /auth/confirm-email?token=` | Confirmação de conta via link do e-mail |
| `POST /auth/resend-confirmation` | Reenvio do e-mail de confirmação |
| `POST /auth/login` | Login (retorna access + refresh token) |
| `POST /auth/refresh` | Rotação de refresh token (com family + grace period) |
| `POST /auth/logout` | Revoga os refresh tokens da sessão |
| `POST /auth/forgot-password` | Solicita e-mail de recuperação de senha |
| `POST /auth/reset-password` | Redefine a senha via token |
| `GET /auth/me` | Dados do usuário autenticado (protegido por JWT) |

Telas e Route Handlers BFF (`next-frontend`):

- `/(auth)/signup`, `/(auth)/login`, `/(auth)/forgot-password` — formulários com React Hook Form + Zod e validação inline.
- `app/api/auth/{signup,login,logout,forgot-password}` — proxy same-origin para a API.

Segurança: senhas com **Argon2**, **JWT** com `JwtAuthGuard` global (opt-out via `@Public()`), **rotação de refresh token** com detecção de reuso, **rate limiting** (`ThrottlerGuard`) nos endpoints de auth, e sessão no navegador via **iron-session** (cookies HTTP-only).

### Upload e Processamento de Vídeos (Fase 03)

Somente backend: ainda não há telas de vídeo no `next-frontend`.

| Método & Rota | Autenticação | Descrição |
|---------------|--------------|-----------|
| `POST /videos` | Obrigatória | Cria o rascunho e abre o upload multipart |
| `GET /videos/{id}` | Opcional | Dados do vídeo |
| `GET /videos/{id}/stream` | Opcional | URL assinada para assistir ao arquivo original |
| `GET /videos/{id}/download` | Opcional | URL assinada para baixar o arquivo original |
| `POST /videos/{id}/upload/part-urls` | Obrigatória | URLs assinadas para enviar as partes |
| `GET /videos/{id}/upload/parts` | Obrigatória | Lista as partes já enviadas, para retomar o upload |
| `POST /videos/{id}/upload/complete` | Obrigatória | Conclui o upload e enfileira o processamento |
| `POST /videos/{id}/reprocess` | Obrigatória | Enfileira de novo um vídeo que falhou |
| `DELETE /videos/{id}/upload` | Obrigatória | Cancela um upload em rascunho e remove o vídeo |

`{id}` é o ID público de 11 caracteres. Nas rotas com autenticação opcional, chamadas anônimas são aceitas (um token inválido recebe 401) e só o dono vê um vídeo que ainda não está `ready`; `stream` e `download` exigem `ready` também para o dono. As rotas de envio e o `reprocess` são exclusivos do dono.

Fluxo:

1. **Rascunho** — `POST /videos` com `title`, `mimeType` e `sizeBytes` cria o vídeo em `draft` e devolve `id`, `partSize` e `partCount`.
2. **Envio em partes** — o cliente pede as URLs em `part-urls` e faz `PUT` de cada parte direto no storage, guardando o `ETag` retornado.
3. **Complete** — `upload/complete` recebe as partes (`partNumber`, `etag`), confere o tamanho do objeto e muda o vídeo para `processing`.
4. **Fila** — a API publica o job na fila `video-processing` (até 3 tentativas, com backoff exponencial).
5. **Worker** — baixa o original, valida contêiner e codecs com `ffprobe` e gera a thumbnail com `ffmpeg`.
6. **Pronto ou erro** — o vídeo termina em `ready` (com duração, resolução e codecs) ou em `error`. O `reprocess` só vale para falhas não permanentes com o arquivo original ainda no storage.

Limites e formatos:

- MIME type declarado `video/mp4` ou `video/webm`.
- Até 10.000.000.000 bytes (10 GB), em partes de 100 MiB (no máximo 96).
- Título com até 100 caracteres.
- Aceitos pelo worker: MP4 com vídeo H.264 e áudio AAC, ou WebM com VP8/VP9/AV1 e Opus/Vorbis, com ou sem áudio.
- Validade das URLs assinadas: 1h para partes, thumbnail e download; 6h para streaming.
- Limite de 100 requisições por 60s nas rotas de vídeo (o padrão da API é 10).
- Não há transcodificação: streaming e download usam o arquivo original.

As limitações conhecidas estão em `docs/phases/phase-03-videos/progress.md`.

## 🛠️ Estrutura do Projeto

```
mba-ia-greenfield-project/
├── docs/
│   ├── project-plan.md                  # Planejamento geral do projeto
│   ├── decisions/                       # Decisões técnicas (TDs)
│   ├── phases/                          # Planos e implementação por fase
│   │   ├── phase-01-configuracao-base/
│   │   ├── phase-02-auth/               # Auth (backend)
│   │   ├── phase-02-auth-frontend/      # Auth (frontend)
│   │   └── phase-03-videos/             # Upload e processamento de vídeos
│   └── diagrams/
│       └── software-arch.mermaid        # Diagrama de arquitetura (C4)
├── nestjs-project/                      # Backend API (NestJS 11)
│   ├── src/
│   │   ├── auth/                        # Cadastro, login, JWT, refresh, reset de senha
│   │   ├── users/                       # Entidade e serviço de usuários
│   │   ├── channels/                    # Canal 1:1 por usuário (nickname do e-mail)
│   │   ├── videos/                      # Entidade, rotas, regras de acesso e produtor da fila
│   │   ├── storage/                     # Operações S3 e URLs assinadas
│   │   ├── video-processing/            # ffprobe/ffmpeg e consumidor da fila
│   │   ├── mail/                        # Envio de e-mails (templates Handlebars)
│   │   ├── common/                      # Filtros, pipes e exceptions de domínio
│   │   ├── config/                      # Configs namespaced (Joi)
│   │   ├── database/                    # data-source, migrations e seeds
│   │   └── worker.ts                    # Ponto de entrada do worker de vídeo
│   ├── test/                            # Testes e2e
│   ├── compose.yaml                     # Docker Compose (API, worker, PostgreSQL, Mailpit, Redis, MinIO)
│   └── Dockerfile.dev
├── next-frontend/                       # Frontend (Next.js 16, App Router)
│   ├── app/                             # Rotas, layouts, páginas e Route Handlers BFF
│   ├── components/                      # Componentes de auth, UI (shadcn) e ícones
│   ├── lib/                             # env, api (openapi-fetch), auth/session
│   ├── mocks/                           # MSW (handlers + server)
│   ├── tests/                           # E2E (Playwright)
│   ├── compose.yaml                     # Docker Compose (dev server)
│   └── Dockerfile.dev
├── .claude/                             # Claude Code: skills, agentes e rules
├── .agents/                             # OpenAI Codex: skills
├── .codex/                              # OpenAI Codex: agentes e configuração
├── AGENTS.md                            # Instruções para IA (Codex)
├── CLAUDE.md                            # Instruções para IA (Claude Code)
├── FC Tube.fig                          # Design system do projeto (Figma)
├── whiteboard.svg                       # Quadro branco do projeto
└── README.md
```

## 📚 Fases do Projeto

| Fase | Descrição | Status |
|------|-----------|--------|
| **01** | Configuração Base do Projeto | ✅ Concluída |
| **02** | Cadastro, Login e Gerenciamento de Conta | ✅ Concluída |
| **03** | Upload e Processamento de Vídeos | ✅ Concluída (backend) |
| **04** | Gerenciamento de Vídeos e Canal | ⏳ Planejada |
| **05** | Página de Visualização do Vídeo | ⏳ Planejada |
| **06** | Interações Sociais (Likes, Comentários, Inscrições) | ⏳ Planejada |
| **07** | Página Inicial, Busca e Finalização | ⏳ Planejada |

Detalhes completos em `docs/project-plan.md`.

## 🤖 Ferramentas de IA

O trabalho da Fase 03 começou no **OpenAI Codex**, com a fundação do projeto portada para ele (`AGENTS.md`, `.agents/` e `.codex/`). O Codex foi usado no porte, na correção dos testes e no research. A partir do plan-context, o trabalho passou para o **Claude Code**, porque o limite de uso do Codex acabou.

A estrutura do Codex foi mantida no repositório; o workflow e os artefatos são os mesmos nas duas ferramentas. As decisões técnicas estão em `docs/decisions/` e o planejamento e a execução da fase em `docs/phases/phase-03-videos/`.

## 📖 Stack Tecnológica

| Camada | Tecnologia |
|--------|------------|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, shadcn/ui, React Hook Form + Zod, iron-session, openapi-fetch |
| Backend | NestJS 11, TypeScript, TypeORM, JWT, Argon2, Mailer (Handlebars) |
| Banco de Dados | PostgreSQL 17 |
| Fila | BullMQ, Redis 8 |
| Object Storage | MinIO (compatível com S3), AWS SDK para S3 |
| Processamento de vídeo | FFmpeg (`ffprobe`/`ffmpeg`) |
| E-mail (dev) | Mailpit |
| Containerização | Docker, Docker Compose |
| Testes | Jest, Supertest (backend); Vitest, MSW, Playwright (frontend) |
| Qualidade | ESLint, Prettier |
</content>
