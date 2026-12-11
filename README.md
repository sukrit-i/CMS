# WebPilot AI (CMS)

Visual website editor for non-technical users. Connect a **GitHub repository**, click text and images in a live preview, then open a clean **Pull Request** — without rewriting the whole codebase.

**Repo:** [https://github.com/sukrit-i/CMS](https://github.com/sukrit-i/CMS)

---

## Project goal

| Goal | How WebPilot does it |
| --- | --- |
| Edit an existing site without coding | Clone repo → build a WPR map of editable elements → click-to-edit preview → surgical file patches |
| Keep Git as source of truth | Every publish creates a branch + Pull Request via GitHub |
| Stay deterministic & cheap | Core pipeline uses **no AI** (parsers + graphs + templates). Optional AI helpers only for polish |
| Stay safe | Preview on a **separate origin**; installs for React/Next run in Docker (not on the host) when available |

**Not the goal:** recovering a full backend/database from a domain URL alone, or installing WordPress/Tina into the customer repo.

---

## How it works (short)

1. User pastes a GitHub repo in Studio (`apps/web`).
2. API clones it into `repo-clean/` and runs `analyzeRepo()` → **WPR** (editable text/images + exact character positions).
3. Preview copies the site to `repo-preview/`, injects temporary `data-wp-id` markers + inspector script.
4. User edits in the iframe sidebar; drafts are saved.
5. **Publish** applies surgical patches to `repo-clean/` and opens a GitHub PR. Markers are never committed.

---

## System design and architecture

### Design principles

1. **GitHub-first source of truth** — clone, analyze, preview, and PR against the customer repository. Domain-only mode is best-effort and incomplete.
2. **Zero-AI core** — detection, indexing, preview, patching, and PR creation do not require an LLM. AI is optional polish only.
3. **Origin isolation** — Studio runs on `localhost:3000`; preview runs on a separate origin (`127.0.0.1:<ephemeral>`). All `postMessage` traffic checks `event.origin`.
4. **Correctness-first patching** — repo-root-relative paths, UTF-16 `start`/`end` indices, `oldValue` pre-check, drift remap via `wpNodeId`, BOM/CRLF restore.
5. **No host installs for customer apps** — Static HTML uses a fast path; Vite/Next prefer Docker (`runsc` when available) with registry-restricted egress.

### High-level architecture

```mermaid
flowchart TB
  User["User in Studio apps/web :3000"] <-->|"REST"| API["apps/api Fastify :4000"]
  User <-->|"postMessage strict origin"| Preview["Preview separate origin"]

  subgraph Core [Core packages]
    WPR["wpr-schema"]
    AE["analysis-engine"]
    PR["preview-runtime"]
    PE["patch-engine"]
    AI["ai-assistant optional"]
  end

  subgraph Storage [Control plane storage]
    CLEAN["repo-clean pristine clone"]
    DB["SQLite drafts and WPR"]
  end

  API --> CLEAN
  API --> DB
  CLEAN --> AE
  AE --> WPR
  CLEAN --> PR
  PR --> Preview
  API --> PE
  PE --> CLEAN
  PE -.-> AI
  CLEAN -->|"Octokit branch and PR"| GH["Customer GitHub repo"]
```

### Layered architecture

| Layer | Component | Responsibility | Main tech |
| --- | --- | --- | --- |
| UI | `apps/web` | Connect repo, iframe editor, drafts, Review & Publish | Next.js 15, React 19 |
| API | `apps/api` | Orchestration, auth token session, SQLite, Octokit | Fastify, better-sqlite / node:sqlite |
| Contracts | `wpr-schema` | WPR, editable elements, patch ops, `wpNodeId` | Zod, UTF-16 spans |
| Analysis | `analysis-engine` | `frontendDir` detect, HTML/JSX parse, env, blast radius | parse5, Babel |
| Preview | `preview-runtime` | Instrument `repo-preview/`, static server / Docker proxy | magic-string, Node HTTP, Docker |
| Patch | `patch-engine` | Verified surgical edits + image staging | magic-string, parse5 |
| Optional | `ai-assistant` | Copy polish, alt text, PR summary | Provider-agnostic HTTP adapters |
| Optional | `domain-crawler` | Public frontend profile from a URL | fetch |

### Request / processing sequence

```mermaid
sequenceDiagram
  autonumber
  participant UI as apps/web
  participant API as apps/api
  participant AE as analysis-engine
  participant PR as preview-runtime
  participant PE as patch-engine
  participant GH as GitHub

  UI->>API: POST /api/projects clone repo
  API->>GH: git clone into repo-clean
  API->>AE: analyzeRepo
  AE-->>API: WPR map
  UI->>API: POST /preview/start
  API->>PR: prepare preview inject data-wp-id
  PR-->>UI: separate-origin preview URL
  UI->>API: POST /drafts text or image ops
  UI->>API: POST /publish
  API->>PE: applyPatchOperations on repo-clean
  API->>GH: branch commit Pull Request
```

### Data model (WPR)

The **Website Project Representation (WPR)** is the edit contract:

- `analysisMeta.frontendDir` / `installDir` — where the site and lockfile live
- `pages[]` → `sections[]` → `elements[]` — editable text/images
- Each element has:
  - `wpNodeId` — stable id `sha256(filePath + astPath + tagName)`
  - `sourceBinding.start` / `end` — UTF-16 indices in normalized source
  - `editability.status` — `editable` | `guarded` | `dynamic_locked`
  - `editability.blastRadius` — `single_page` | `shared_component`

Draft edits are `WprPatchOperation`s (`update_text` | `replace_image`) stored in SQLite until publish.

### Preview marking vs publish

| Concern | `repo-clean/` | `repo-preview/` | GitHub PR |
| --- | --- | --- | --- |
| Source of truth | Yes | No (photocopy) | Yes (patched clean files) |
| `data-wp-id` / inspector | Never | Yes (temporary) | Never |
| User text/image changes | Applied on publish | Optimistic DOM + re-sync | Clean surgical diff |

### Security boundaries

```mermaid
flowchart LR
  Studio["Studio cookies and tokens"] -.->|"blocked by browser origin"| Iframe["Customer preview JS"]
  Iframe -->|"postMessage + origin check"| Studio
  Host["Host machine"] -->|"no pnpm install of customer app"| Docker["Preview container optional"]
  Docker -->|"registry egress proxy"| NPM["npm registry only"]
```

- Customer JS in the iframe cannot read Studio cookies/tokens (separate origin).
- Analysis never executes untrusted project code.
- Secrets: store env **names** / dummy preview values only — never commit real `.env` values.
- Clone error responses redact Authorization headers and tokens.

---

## Requirements

- **Node.js** 22+ (LTS recommended)
- **pnpm** 9+ (repo declares `pnpm@12.28.0`; `corepack enable` helps)
- **Git**
- Optional: **Docker** (for Vite/React / Next.js sandboxed previews)
- Optional: GitHub token (needed to open PRs; leave blank for public clone-only)

---

## Installation

```bash
git clone https://github.com/sukrit-i/CMS.git
cd CMS
pnpm install
```

Build packages (needed before some scripts / first API use from `dist`):

```bash
pnpm --filter @webpilot/wpr-schema build
pnpm --filter @webpilot/analysis-engine build
pnpm --filter @webpilot/preview-runtime build
pnpm --filter @webpilot/patch-engine build
pnpm --filter @webpilot/ai-assistant build
pnpm --filter @webpilot/domain-crawler build
pnpm --filter @webpilot/api build
```

Or simply:

```bash
pnpm -r build
```

---

## Run on localhost

Open **two terminals** from the repo root:

```bash
# Terminal 1 — API (http://127.0.0.1:4000)
pnpm --filter @webpilot/api dev

# Terminal 2 — Studio UI (http://localhost:3000)
pnpm --filter @webpilot/web dev
```

Then open **http://localhost:3000**.

### Quick test connect

| Field | Value |
| --- | --- |
| Repository | `wesort/simple-website` |
| Branch | `master` |
| GitHub token | leave blank |

Private repos need a token with access to that repo. Prefer leaving the token blank for public clones (fine-grained PATs without repo access often return 403).

---

## Useful scripts

| Command | What it does |
| --- | --- |
| `pnpm --filter @webpilot/api dev` | Start Fastify API with watch |
| `pnpm --filter @webpilot/web dev` | Start Next.js Studio on `:3000` |
| `pnpm test` | Run Vitest across packages/apps |
| `pnpm typecheck` | Typecheck all workspaces |
| `pnpm -r build` | Build all packages and apps |

---

## Monorepo layout (quick review)

```
CMS/
├── apps/
│   ├── api/                 # Fastify backend — clone, analyze, preview, drafts, PR
│   └── web/                 # Next.js Studio UI — connect repo, iframe editor
├── packages/
│   ├── wpr-schema/          # Shared Zod contracts, UTF-16 spans, wpNodeId
│   ├── analysis-engine/     # Detect frontendDir, parse HTML/JSX, env scan, blast radius
│   ├── preview-runtime/     # Instrument preview, static server, Docker sandbox
│   ├── patch-engine/        # Surgical magic-string edits + image staging
│   ├── ai-assistant/        # Optional LLM helpers (stub without API keys)
│   └── domain-crawler/      # Best-effort domain-only frontend profile (post-MVP)
├── templates/
│   └── static-marketing/    # Predesigned static HTML starter
├── docker/
│   └── preview-sandbox.Dockerfile
├── package.json             # Root scripts + pnpm workspaces
├── pnpm-workspace.yaml
├── turbo.json
└── vitest.config.ts
```

### Packages / apps at a glance

| Path | Package name | Role |
| --- | --- | --- |
| `apps/web` | `@webpilot/web` | Editor UI (Next.js 15 + React 19) |
| `apps/api` | `@webpilot/api` | Control plane (Fastify + Octokit + SQLite) |
| `packages/wpr-schema` | `@webpilot/wpr-schema` | WPR + patch operation schemas |
| `packages/analysis-engine` | `@webpilot/analysis-engine` | Static analysis (parse5, Babel) |
| `packages/preview-runtime` | `@webpilot/preview-runtime` | Preview marking + servers |
| `packages/patch-engine` | `@webpilot/patch-engine` | Apply verified text/image patches |
| `packages/ai-assistant` | `@webpilot/ai-assistant` | Optional copy/alt/PR AI helpers |
| `packages/domain-crawler` | `@webpilot/domain-crawler` | Domain frontend profile (incomplete by design) |

### Key source files

| File | Purpose |
| --- | --- |
| `apps/web/src/app/page.tsx` | Studio UI (connect, preview iframe, drafts, PR) |
| `apps/api/src/routes/projects.ts` | REST routes: projects, preview, drafts, publish, AI, domain |
| `apps/api/src/services/github.service.ts` | Clone repo + create branch/PR |
| `apps/api/src/services/preview-manager.ts` | Orchestrates preview sync (static or Docker) |
| `packages/analysis-engine/src/analyze-repo.ts` | Main analyze entry |
| `packages/analysis-engine/src/workspace-detector.ts` | `frontendDir` / `installDir` detection |
| `packages/preview-runtime/src/html-instrumentor.ts` | Inject `data-wp-id` into HTML preview |
| `packages/patch-engine/src/surgical-patcher.ts` | Apply edits with `oldValue` + drift remap |
| `packages/wpr-schema/src/schema.ts` | Canonical data contracts |

---

## Delivery slices

1. **Static HTML** — zero Docker, real PR path (working)
2. **Vite + React** — Docker sandbox + JSX indexing
3. **Next.js App Router** — Image/Link, env placeholders, literal `.map()` / props
4. **UX + optional AI** — undo/redo, review modal, blast-radius badges, AI polish
5. **Post-MVP** — templates + domain crawler

---

## Notes

- Preview markers (`data-wp-id`, inspector script) exist only in `repo-preview/` — never in the PR.
- Do not commit `.env`, tokens, or `.webpilot-data/`.
- Docker image for sandboxed previews: build `docker/preview-sandbox.Dockerfile` as `webpilot-preview-sandbox:local` when testing React/Next with containers.
