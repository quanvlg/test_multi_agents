# AGENTS.md — Production-Grade Vibe Coding Ruleset

> Binding engineering standard for every AI agent and human writing code in this repository.
> Keywords: **MUST** = non-negotiable · **NEVER** = forbidden · **SHOULD** = default unless a written reason exists in the PR/ADR.
> Precedence: Security > Data integrity > Availability > Maintainability > Speed of delivery.
> If a request conflicts with a MUST/NEVER rule: stop, state the conflict, propose a compliant alternative. Do not silently comply.

---

## 0. Agent Operating Protocol (applies to every task)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| AG-01 | MUST read existing structure, conventions, and `docs/adr/` before writing code. Extend existing patterns; do not invent parallel ones. | Creating a second HTTP client, logger, or config loader beside the existing one. | `grep` shows a single implementation per cross-cutting concern. |
| AG-02 | MUST state assumptions explicitly at the top of the response/PR when requirements are ambiguous. | Guessing silently about auth, tenancy, or data retention. | PR description has an "Assumptions" section. |
| AG-03 | MUST deliver tests, migrations, config keys (`.env.example`), and docs in the same change as the feature. | "TODO: add tests later". | CI fails if new module has 0 tests or new env var is absent from `.env.example`. |
| AG-04 | NEVER introduce a new dependency without justification (purpose, maintenance status, license, size). Prefer stdlib/existing deps. | Adding a package for a 10-line utility. | PR lists each new dep with rationale; license check passes. |
| AG-05 | NEVER emit placeholder code that looks finished (`return true // TODO auth`). Unimplemented paths MUST fail closed with an explicit error. | Stubs that bypass checks in production. | `grep -rn "TODO\|FIXME\|XXX"` in security paths = 0; stubs throw `NotImplemented`. |
| AG-06 | MUST keep changes scoped. One concern per PR; no drive-by refactors mixed with features. | 2,000-line PR "add login + refactor utils + bump deps". | Diff touches only files relevant to the stated goal. |

---

## 1. Security & Vulnerability Prevention (SEC)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| SEC-01 | NEVER hardcode secrets, keys, tokens, passwords, or connection strings. Load from env/secret manager via the config module only. | `const API_KEY = "sk-..."`; secrets in Dockerfile, tests, or frontend bundles. | Secret scanner (gitleaks/trufflehog) in pre-commit + CI; `.env` in `.gitignore`. |
| SEC-02 | MUST validate every external input (HTTP body/query/headers, webhooks, queue messages, files, env) at the boundary against an explicit schema (Zod/Pydantic/JSON Schema). Reject unknown fields. | Trusting `req.body` shape; validating only on the client. | Every handler's first step is schema parse; fuzz/negative tests exist. |
| SEC-03 | MUST use parameterized queries or ORM query builders. NEVER build SQL/NoSQL/shell/LDAP commands via string concatenation. | `` `SELECT * FROM users WHERE id=${id}` ``; `exec("convert " + filename)`. | Static analysis (Semgrep/CodeQL) rules for injection pass; no raw-string queries. |
| SEC-04 | MUST enforce authorization server-side on every request using RBAC/ABAC policy checks at the application layer, including object-level (tenant/owner) checks. Default deny. | Hiding buttons in UI as "security"; checking role but not ownership (IDOR). | Policy tests: each endpoint × role × foreign-tenant object → expected 403/404. |
| SEC-05 | MUST apply least privilege to DB users, service accounts, IAM roles, API tokens, and containers (non-root, read-only FS where possible). | App connecting as DB superuser; `*:*` IAM policies. | IaC review; container runs with `USER` non-root; DB grants audited. |
| SEC-06 | MUST defend against XSS: context-aware output encoding, framework auto-escaping, strict CSP, no `dangerouslySetInnerHTML`/`v-html`/`innerHTML` with untrusted data (sanitize with DOMPurify if unavoidable). | Rendering user markdown as raw HTML. | CSP header present; lint rule bans raw HTML sinks. |
| SEC-07 | MUST defend against CSRF for cookie-based auth: `SameSite=Lax/Strict`, CSRF tokens on state-changing requests, `HttpOnly`+`Secure` cookies. | State changes via GET; session token in `localStorage`. | Security tests submit cross-origin forms → rejected. |
| SEC-08 | MUST defend against SSRF: outbound URL fetches use allowlisted hosts/schemes, block private/link-local/metadata IP ranges after DNS resolution, disable redirects or re-validate each hop. | Fetching any user-supplied URL (`169.254.169.254`). | Test with internal IPs, DNS rebinding, redirect chains → blocked. |
| SEC-09 | MUST hash passwords with Argon2id/bcrypt/scrypt; use vetted libraries for crypto, JWT, sessions, OAuth. NEVER roll your own crypto or accept `alg: none`. | MD5/SHA1 passwords; custom JWT parser. | Dependency + code review; JWT verification pins algorithms and audience/issuer. |
| SEC-10 | MUST fail closed: on auth-provider error, policy evaluation error, or missing config → deny/abort, never allow. | `catch { return true }` in permission check. | Unit tests inject provider failure → access denied. |
| SEC-11 | MUST pin dependencies via lockfile, run SCA (`npm audit`/`pip-audit`/Dependabot/Renovate), and block builds on critical CVEs. Verify package names (anti-typosquat / AI-hallucinated packages). | Installing a package the AI "remembered" that doesn't exist or is squatted. | CI SCA gate; new package names verified on official registry. |
| SEC-12 | MUST validate file uploads: size limits, MIME sniffing (not extension), randomized storage names, store outside web root/in object storage, scan if risk warrants. | Saving `req.file.originalname` to `/public`. | Upload tests with oversized, polyglot, and path-traversal names → rejected. |
| SEC-13 | NEVER log secrets, tokens, passwords, full PANs, or sensitive PII. Use a redaction layer in the logger. | `log.info(req.headers)` including `Authorization`. | Log redaction unit test; grep logs in staging for token patterns. |
| SEC-14 | MUST set security headers: HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors`; strict CORS allowlist (never `*` with credentials). | `Access-Control-Allow-Origin: *` + cookies. | Header scan (e.g., securityheaders/ZAP baseline) in CI. |

---

## 2. Self-Defense & Resilience (RES)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| RES-01 | MUST rate-limit all public endpoints (per IP + per identity + per tenant), with stricter limits on auth, signup, password reset, OTP, search, and expensive/AI endpoints. Return `429` + `Retry-After`. | Unlimited login attempts; unlimited LLM calls billed to you. | Load test exceeds limit → 429; limits are config-driven, not hardcoded. |
| RES-02 | MUST throttle brute force: progressive delay/lockout per account + IP, CAPTCHA/challenge after threshold, generic error messages (no user enumeration). | "User not found" vs "Wrong password". | Test: N failed logins → lockout; responses identical for unknown vs wrong password. |
| RES-03 | MUST set explicit timeouts on every outbound call (HTTP, DB, cache, queue, AI). No infinite defaults. | `fetch(url)` with no timeout. | Code review + lint rule; chaos test with slow dependency → bounded latency. |
| RES-04 | MUST retry only idempotent/transient failures, with exponential backoff + jitter and a max attempt cap. NEVER retry 4xx (except 408/429). | Tight retry loop amplifying an outage. | Retry policy unit tests; retry count visible in metrics. |
| RES-05 | MUST wrap unstable dependencies in a circuit breaker with fallback behavior. | Every request waiting 30s on a dead service. | Chaos test: dependency down → breaker opens, fast-fail/fallback observed. |
| RES-06 | MUST degrade gracefully: non-critical features (recommendations, analytics, AI) fail soft; core flows (auth, checkout, data writes) stay available. | Homepage 500s because analytics is down. | Feature dependency map documented; chaos test per non-critical dependency. |
| RES-07 | MUST bound resources: request body size, pagination max page size, query result limits, upload size, concurrency/worker pools, queue depth. | `GET /items` returns 2M rows. | Tests for limits; max page size enforced server-side. |
| RES-08 | MUST emit audit/anomaly events for security-relevant actions: login success/fail, role change, permission denial spikes, admin actions, data export, key rotation. | Only logging errors. | Audit event schema exists; alert rules on anomaly thresholds. |
| RES-09 | SHOULD use bulkheads: separate pools/queues for critical vs background work so one cannot starve the other. | Report generation exhausting DB pool used by login. | Pool config per workload class. |

---

## 3. Operational Stability (OPS)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| OPS-01 | MUST make mutations and webhook handlers idempotent: accept `Idempotency-Key`, store processed keys/event IDs with TTL, return the original result on replay. | Double charge on client retry; duplicate webhook creating two orders. | Test: same request/event sent twice → one side effect. |
| OPS-02 | MUST log as structured JSON with fields: `timestamp`, `level`, `service`, `env`, `version`, `trace_id`, `span_id`, `request_id`, `tenant_id`, `user_id` (hashed if needed), `event`, `msg`. | `console.log("error!!!", err)`. | Log schema test; every request log line carries `trace_id`. |
| OPS-03 | MUST propagate correlation via W3C `traceparent` across HTTP, queues, and jobs; instrument with OpenTelemetry. | Trace breaks at the queue boundary. | A single trace spans API → queue → worker in tracing UI. |
| OPS-04 | MUST expose `/healthz` (liveness: process alive, no dependency checks) and `/readyz` (readiness: critical deps reachable, migrations applied). | Liveness probe checking DB → restart storm during DB blip. | Probe endpoints tested; k8s/compose probes configured. |
| OPS-05 | MUST handle errors deterministically: typed domain errors → mapped to stable HTTP codes and a standard error envelope (`{error:{code,message,trace_id}}`, RFC 9457 compatible). | Raw stack traces / SQL errors returned to clients. | Contract tests on error responses; prod sets `DEBUG=false`. |
| OPS-06 | NEVER swallow exceptions. Every `catch` MUST either handle meaningfully, rethrow with context, or log + convert to a typed error. | `catch (e) {}`; `except: pass`. | Lint rule (`no-empty`, `B001`/`BLE001`) as error. |
| OPS-07 | MUST support graceful shutdown: on SIGTERM stop accepting work, drain in-flight requests/jobs within a deadline, close pools. | Killing workers mid-transaction. | Test: SIGTERM during load → zero 5xx from in-flight requests. |
| OPS-08 | MUST expose RED/USE metrics (rate, errors, duration; saturation of pools/queues) and define SLOs + alerts for critical paths. | Learning about outages from users. | Dashboard + alert rules exist in repo (`ops/`). |
| OPS-09 | MUST use the transactional outbox (or equivalent) when a DB write and an event publish must both happen. | Write DB, then publish; crash between = lost event. | Outbox table + relay; test crash between steps → event still delivered. |

---

## 4. Scalable Deployment & Replication (DEP)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| DEP-01 | MUST follow 12-Factor: config via env, backing services as attached resources, logs to stdout, disposable processes, dev/prod parity. | Config files edited on the server; logs written to local disk. | App starts from a clean container with only env vars. |
| DEP-02 | MUST centralize config in one typed module that validates all env vars at boot and fails fast on missing/invalid values. | `process.env.X` scattered across 40 files. | Boot with a missing required var → process exits non-zero with clear message. |
| DEP-03 | MUST ship as a container: multi-stage build, pinned base image digest, non-root user, minimal runtime image, `.dockerignore`. | `FROM node:latest`, running as root, copying `.git` and `.env`. | Image scan (Trivy/Grype) in CI; `docker inspect` user ≠ root. |
| DEP-04 | MUST produce reproducible builds: committed lockfiles, deterministic install (`npm ci`, `uv sync --frozen`, `poetry install --no-update`), versioned artifacts tagged with git SHA + SemVer. | `npm install` in CI producing different trees. | Two builds from same SHA → same dependency tree/digest. |
| DEP-05 | MUST keep app instances stateless: sessions in a shared store or signed tokens, files in object storage, jobs in a queue, caches rebuildable. | In-memory sessions; files written to container FS. | Run 2+ replicas behind LB; kill one → no user-visible state loss. |
| DEP-06 | MUST make DB migrations zero-downtime using expand → migrate/backfill → contract across separate releases. NEVER rename/drop a column in the same release that stops using it. | `ALTER TABLE ... RENAME COLUMN` deployed with new code. | Migration review checklist; old and new app versions both run against the migrated schema. |
| DEP-07 | MUST run migrations as a separate, versioned, idempotent step (job/init container), not on every app boot in multi-replica setups. | 5 replicas racing to migrate. | Deploy pipeline has an explicit migrate stage with locking. |
| DEP-08 | MUST provide runbooks: `README` (local setup in ≤5 commands), `docs/runbooks/` (deploy, rollback, rotate secrets, restore backup, incident triage). | Tribal knowledge. | New engineer/agent can run the app locally from README alone. |
| DEP-09 | MUST have CI/CD gates: lint, typecheck, unit, integration, SCA, secret scan, image scan, migration check; deploy via progressive rollout with automated rollback on SLO breach. | Deploying from a laptop. | Pipeline definition in repo; protected main branch. |
| DEP-10 | MUST define backups + tested restore (RPO/RTO documented) for every stateful store. | Backups never restored. | Scheduled restore drill evidence in `docs/runbooks/`. |

---

## 5. Maintainability (MNT)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| MNT-01 | MUST organize by domain module (feature), not by technical layer at the top level. | `/controllers`, `/services`, `/models` with 200 files each. | Top-level `src/modules/<domain>/` structure. |
| MNT-02 | MUST keep domain logic pure: no HTTP, DB, framework, SDK, or env access inside `domain/`. I/O lives in adapters. | Entity method calling `axios` or ORM. | Architecture lint (dependency-cruiser / import-linter / ArchUnit) forbids `domain → infra` imports. |
| MNT-03 | MUST define explicit contracts: request/response schemas, event schemas, and port interfaces are typed and versioned; types derived from schemas (single source of truth). | `any`/`dict` everywhere; types duplicated by hand in FE and BE. | `strict` type checking on; OpenAPI/JSON Schema generated or validated in CI. |
| MNT-04 | MUST keep units small and single-purpose: functions ≤ ~50 lines, files ≤ ~400 lines, cyclomatic complexity ≤ 10 (SHOULD; justify exceptions). | 1,500-line `utils.ts` god file. | Linter complexity/size rules. |
| MNT-05 | MUST comment *why* (business rule, trade-off, non-obvious constraint, link to ADR/ticket). NEVER comment the obvious *what*. | `// increment i` ; no explanation for a magic `* 1.07`. | Review; magic numbers extracted to named constants. |
| MNT-06 | MUST provide testable seams: dependencies injected via constructor/params (ports), clock/random/ID generators injectable. | `new Date()` and `Math.random()` buried in domain logic. | Domain tests run without network, DB, or real time. |
| MNT-07 | MUST maintain a test pyramid: unit (domain), integration (adapters against real DB/queue via Testcontainers), contract (API/events), a few E2E for critical journeys. Coverage on domain ≥ 80%. | Only E2E tests; or 100% coverage of getters. | CI coverage report per layer. |
| MNT-08 | MUST enforce formatting/linting/type-checking automatically (pre-commit + CI). | Style debates in review. | `make check` / `npm run check` runs all gates. |
| MNT-09 | MUST record significant decisions as ADRs (`docs/adr/NNNN-title.md`: context, decision, consequences). | "Why did we pick X?" — nobody knows. | ADR exists for each framework/DB/infra/vendor choice. |

---

## 6. Admin Dashboard / Control Plane (ADM)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| ADM-01 | MUST provide an admin plane as a separate module (`modules/admin`) with its own routes/prefix (`/admin/api/*`), reusing domain use-cases via ports — never direct DB writes. | Admin panel running raw SQL on prod tables. | Admin code imports only application/use-case interfaces. |
| ADM-02 | MUST gate admin access with strong auth: SSO/OIDC + mandatory MFA (WebAuthn preferred), short sessions, re-auth for destructive actions, optional IP/VPN allowlist. | Shared `admin/admin123` account. | Auth tests; no local password login for admins in prod. |
| ADM-03 | MUST apply fine-grained admin RBAC (e.g., `viewer`, `support`, `operator`, `security`, `superadmin`) with least privilege; superadmin is break-glass and alerted. | Every staff member is superadmin. | Role matrix in `docs/admin-rbac.md` + policy tests. |
| ADM-04 | MUST write an immutable audit record for every admin action: actor, role, action, target, before/after diff, reason, timestamp, IP, trace_id. Audit log is append-only and not editable from the admin UI. | Admin can delete their own audit entries. | Audit table has no UPDATE/DELETE grants for app user; tests assert event written. |
| ADM-05 | MUST include: system health view (probes, error rates, queue depth, breaker states), user/role/tenant management, config viewer (secrets masked), feature flags, rate-limit overrides, audit log search. | Ops via SSH + DB console. | Admin capability checklist ticked in release notes. |
| ADM-06 | MUST make manual interventions safe: dry-run preview, typed confirmation for destructive ops, mandatory reason field, scoped to single tenant/entity by default, reversible where possible, two-person approval for bulk/irreversible actions. | One-click "delete all users of tenant". | Tests for dry-run and confirmation flows. |
| ADM-07 | MUST implement feature flags and kill switches through a `FeatureFlagPort` (adapter: in-house table, Unleash, LaunchDarkly, etc.), evaluated server-side, with default-off for new features. | `if (process.env.NEW_UI)` scattered; flags only in frontend. | Flag evaluation centralized; kill switch tested in staging. |
| ADM-08 | SHOULD support user impersonation only as read-only or explicitly flagged sessions, visibly bannered, time-limited, and audited. | Silent impersonation with full write access. | Impersonation events in audit log; banner present. |

---

## 7. Microservice-Ready Evolution (MSR)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| MSR-01 | MUST start as a modular monolith: one deployable, multiple bounded-context modules, each with `domain/`, `application/`, `ports/`, `adapters/`, and a public `api` (facade) file. | Microservices on day one for a 2-person team; or a big ball of mud. | Module map in `docs/architecture.md`. |
| MSR-02 | MUST communicate across modules only via (a) the target module's public facade interface or (b) published domain events. NEVER import another module's internals. | `orders` importing `billing/infra/repository`. | Architecture lint fails on cross-module internal imports. |
| MSR-03 | MUST enforce data ownership: each module owns its tables/schema (prefix or separate DB schema). NEVER join or write across module tables. | `SELECT ... FROM orders JOIN invoices` across modules. | DB schema per module; repository queries scanned for foreign table names. |
| MSR-04 | MUST reference other modules' entities by ID only, not by object/foreign key graph. | ORM relations spanning module boundaries. | No cross-module ORM relations. |
| MSR-05 | MUST use an internal `EventBusPort` (in-process adapter now; Kafka/NATS/SQS/RabbitMQ adapter later) with versioned event schemas, published via outbox (OPS-09). Consumers are idempotent. | Synchronous chains of 5 module calls for side effects. | Event catalog in `contracts/events/`; consumer replay test. |
| MSR-06 | MUST design module facades to be network-safe: DTOs (serializable, no live ORM objects), explicit errors, no shared transactions across modules (use sagas/compensation). | Facade returns lazy-loaded ORM entity; one DB transaction spanning two modules. | Facade signatures use plain DTOs; no cross-module transaction. |
| MSR-07 | MUST be able to extract a module by replacing its facade with an HTTP/gRPC client adapter and its in-process bus with a broker adapter — with zero changes to domain code. | Extraction requires rewriting business logic. | Extraction checklist in `docs/architecture.md`; a contract test suite runs against both in-process and remote facade. |

---

## 8. Cross-Platform Compatibility (XPL)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| XPL-01 | MUST build paths with path APIs (`path.join`, `pathlib`), never string concatenation with `/` or `\`. NEVER hardcode absolute machine paths. | `"C:\\Users\\me\\project"`, `"/home/me/data"`. | Grep for absolute paths = 0; CI matrix runs on Linux + macOS + Windows where relevant. |
| XPL-02 | MUST normalize line endings via `.gitattributes` (`* text=auto eol=lf`; shell scripts `eol=lf`) and `.editorconfig`. | Bash scripts breaking with `\r`. | `.gitattributes` present; CI checks. |
| XPL-03 | MUST provide task runners that work cross-platform (`package.json` scripts, `make` + documented Windows path via WSL/`just`/`task`), or containerized dev (devcontainer/compose). | Bash-only scripts using GNU-specific flags (`sed -i ''` vs `sed -i`). | `README` setup verified on ≥2 OSes or via devcontainer. |
| XPL-04 | MUST store and transmit time in UTC (ISO 8601), convert to user TZ only at presentation; use UTF-8 everywhere; locale-aware formatting at the edge. | Server-local time in DB; ASCII assumptions breaking Vietnamese/emoji. | Tests with non-UTC TZ and non-ASCII input. |
| XPL-05 | MUST build responsive, accessible UI: mobile-first layouts, fluid units, WCAG 2.2 AA (semantic HTML, keyboard nav, contrast, labels). | Fixed 1440px layouts; div-buttons. | Lighthouse/axe checks in CI; viewport tests at 360/768/1280. |
| XPL-06 | MUST expose standard APIs: REST/JSON with OpenAPI, or typed contracts (gRPC/protobuf, GraphQL schema, tRPC). Consistent naming, pagination, filtering, and error envelope. | Ad-hoc endpoints returning differently shaped JSON. | OpenAPI/schema lint (Spectral) in CI. |
| XPL-07 | NEVER assume case-sensitive or case-insensitive filesystems, specific shells, or locally installed CLIs without declaring them. | Importing `./User` when file is `user.ts` (works on macOS, breaks on Linux). | CI on Linux; tool versions pinned (`.tool-versions`/`.nvmrc`/`mise`). |

---

## 9. Minimal Platform Lock-In (LCK)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| LCK-01 | MUST wrap every external provider behind an internal port (interface) owned by the app: `DbPort`/repositories, `CachePort`, `QueuePort`/`EventBusPort`, `BlobStoragePort`, `AuthProviderPort`, `EmailPort`, `PaymentPort`, `LLMPort`, `SearchPort`, `FeatureFlagPort`, `SecretsPort`. | Calling `stripe.*`, `s3.*`, `openai.*`, `supabase.*` from use-cases or UI. | Vendor SDK imports allowed only in `adapters/` (architecture lint). |
| LCK-02 | MUST define ports in domain language, not vendor language. Ports expose what the app needs, not the SDK's full surface. | `BlobStoragePort.putObject(Bucket, Key, ACL)` mirroring AWS. | Port method names/types contain no vendor terms. |
| LCK-03 | MUST keep adapters thin: translation + error mapping + retries/timeouts only; zero business rules. | Pricing logic inside the Stripe adapter. | Adapter files small; business tests don't need adapters. |
| LCK-04 | MUST provide at least one fake/in-memory adapter per port for tests and local dev. | Tests requiring real cloud credentials. | `adapters/fake/*` exists; unit tests run offline. |
| LCK-05 | MUST select adapters via config/composition root (DI), not `if/else` across the codebase. | `if (provider === "aws") ... else if ("gcp")` in 30 places. | Single composition root wires adapters. |
| LCK-06 | SHOULD prefer portable standards: PostgreSQL-compatible SQL, S3-compatible storage API, OIDC/OAuth2, OpenTelemetry, SMTP, CloudEvents, Docker/OCI. Avoid proprietary-only features in core paths unless an ADR justifies it. | Core logic depending on a vendor-only DB trigger or edge-runtime API. | ADR exists for each proprietary dependency with exit strategy. |
| LCK-07 | MUST own the data: user IDs are internal (not provider subject IDs as PK), export/backup in open formats is possible. | Using Firebase/Auth0 UID as the primary key everywhere. | Internal `user_id` with mapping table to provider identities. |
| LCK-08 | MUST treat AI/LLM providers as swappable: `LLMPort` with model name, prompt templates, and limits in config; prompts versioned in repo; outputs schema-validated; token/cost budgets enforced. | Prompt strings and model IDs inline in route handlers; unvalidated LLM JSON trusted. | Swap model via config in staging; schema validation tests on LLM output. |

---

## 10. Versioning & Compatibility (VER)

| ID | Directive | Anti-Pattern | Verification |
|---|---|---|---|
| VER-01 | MUST use SemVer for the app/releases, public APIs, SDKs, and event/message schemas. Breaking change = MAJOR. | Shipping a breaking API change as a patch. | Release tooling (changesets/semantic-release) derives version from commits. |
| VER-02 | MUST use Conventional Commits (`feat:`, `fix:`, `feat!:`/`BREAKING CHANGE:`) and keep `CHANGELOG.md` (Keep a Changelog format) updated per release. | Commits like "update", "fix stuff". | Commit lint in CI; changelog generated/validated. |
| VER-03 | MUST version public HTTP APIs explicitly (`/v1/...` or `Accept-Version` header) and support N-1 for a declared window. | Changing response shape of `/users` in place. | Contract tests for current and previous versions. |
| VER-04 | MUST evolve schemas additively: add optional fields; never remove/rename/retype within a major version. Consumers MUST ignore unknown fields. | Removing a field that mobile clients still read. | Schema diff check (openapi-diff / buf breaking / JSON Schema compat) in CI. |
| VER-05 | MUST follow a deprecation policy: mark deprecated (`Deprecation` + `Sunset` headers, docs, changelog), announce ≥ 1 minor release (or a stated period, e.g., 90 days) before removal, track usage of deprecated paths. | Silent removal. | Deprecated endpoints emit metrics + headers; removal PR references the notice. |
| VER-06 | MUST keep migrations forward-only, ordered, immutable once merged, and backward-compatible with the previously deployed app version (see DEP-06). | Editing an already-applied migration file. | CI checks migration files are append-only. |
| VER-07 | MUST commit lockfiles and pin runtime/tool versions (`.nvmrc`, `.python-version`, `.tool-versions`, base image digests). Automated dependency update PRs run the full test suite. | Floating `^` ranges with no lockfile; "works on my machine". | Lockfile present and CI uses frozen install. |

---

## 11. Reference Architecture & Extraction Seams

```mermaid
flowchart LR
    subgraph Clients
        WEB["Web / Mobile UI"]
        EXT["3rd-party / Webhooks"]
        OPSU["Operators"]
    end

    subgraph Edge["Edge / Gateway"]
        GW["TLS · WAF · CORS · Rate Limit · AuthN · Trace ID"]
    end

    subgraph Monolith["Modular Monolith - single deployable"]
        direction TB
        subgraph InboundAdapters["Inbound Adapters"]
            HTTP["HTTP / GraphQL Controllers + Schema Validation"]
            CONS["Event Consumers / Jobs - idempotent"]
        end

        subgraph Core["Core Domain - pure, no I/O"]
            direction LR
            MA["Module A: Identity<br/>domain · application · facade"]
            MB["Module B: Orders<br/>domain · application · facade"]
            MC["Module C: Billing<br/>domain · application · facade"]
        end

        subgraph Ports["Ports - app-owned interfaces"]
            P1["RepoPort · CachePort · BlobStoragePort"]
            P2["EventBusPort · AuthProviderPort · PaymentPort"]
            P3["LLMPort · EmailPort · FeatureFlagPort · SecretsPort"]
        end

        subgraph Admin["Admin Plane - /admin"]
            ADM["SSO + MFA · Admin RBAC · Health · Flags · Rate-limit overrides · Tenant/User mgmt"]
            AUD[("Append-only Audit Log")]
        end

        OUTBOX[("Outbox table")]
    end

    subgraph OutboundAdapters["Outbound Adapters - swappable"]
        DBA["Postgres adapter<br/>schema per module"]
        BUSA["In-proc bus now<br/>Kafka/NATS/SQS later"]
        VEND["S3-compatible · OIDC · Stripe · LLM providers · SMTP"]
        FAKE["Fake / In-memory adapters for tests"]
    end

    OBS["OpenTelemetry · JSON Logs · Metrics · Alerts"]

    WEB --> GW
    EXT --> GW
    OPSU --> GW
    GW --> HTTP
    GW --> ADM
    HTTP --> MA
    HTTP --> MB
    HTTP --> MC
    CONS --> MB
    ADM -->|"use-cases only"| MA
    ADM -->|"use-cases only"| MB
    ADM --> AUD
    MB -.->|"facade call by ID"| MC
    MB -->|"domain event"| OUTBOX
    OUTBOX --> BUSA
    BUSA --> CONS
    MA --> P1
    MB --> P1
    MB --> P2
    MC --> P2
    MC --> P3
    P1 --> DBA
    P2 --> BUSA
    P2 --> VEND
    P3 --> VEND
    P1 -.-> FAKE
    Monolith -.-> OBS

    MC ==>|"EXTRACTION SEAM: replace facade with HTTP/gRPC client + bus with broker; domain code unchanged"| SVC["Future Billing Service<br/>own DB · own deploy"]
```

**Dependency rule:** `adapters → ports ← application → domain`. Domain imports nothing outside itself. Modules talk via facades or events only. Vendors appear only in `adapters/`.

### Canonical layout

```
src/
  modules/
    <domain>/
      domain/          # entities, value objects, domain services, domain errors (pure)
      application/     # use-cases, policies (RBAC/ABAC checks), DTOs
      ports/           # interfaces this module needs
      adapters/
        inbound/       # http handlers, consumers (schema-validated)
        outbound/      # db repos, vendor clients
        fake/          # in-memory implementations for tests
      api.ts           # public facade — the ONLY importable surface for other modules
  admin/               # admin plane (uses module facades/use-cases)
  platform/            # config, logger, tracing, http client (timeouts/retry/breaker), event bus, outbox
  composition-root.ts  # wires adapters to ports by config
contracts/             # OpenAPI, event schemas (versioned)
migrations/            # forward-only, per-module schema
docs/adr/  docs/runbooks/  docs/architecture.md
```

---

## 12. Definition of Done (every PR — agent MUST self-check and report)

- [ ] No secrets in code/config/tests; new env vars added to `.env.example` and config schema (SEC-01, DEP-02)
- [ ] All new inputs schema-validated; authz checked server-side incl. object ownership (SEC-02, SEC-04)
- [ ] Outbound calls have timeout + bounded retry; non-critical deps fail soft (RES-03/04/06)
- [ ] Mutations/webhooks idempotent; logs structured with `trace_id`; no empty catches (OPS-01/02/06)
- [ ] Migrations follow expand/contract and are backward-compatible (DEP-06, VER-06)
- [ ] Domain has no I/O/vendor imports; no cross-module internal imports or table access (MNT-02, MSR-02/03, LCK-01)
- [ ] Tests: unit for domain, integration for adapters, negative/abuse cases for security paths (MNT-07)
- [ ] Admin-affecting changes write audit events (ADM-04)
- [ ] API/event changes are additive or version-bumped; CHANGELOG updated (VER-01/02/04)
- [ ] Lint, typecheck, SCA, secret scan, image scan all green (DEP-09)
- [ ] PR lists: Assumptions · New deps + rationale · Risk/rollback plan

---

## 13. Hard Stops (agent MUST refuse and propose an alternative)

1. Committing or printing real secrets/credentials.
2. Disabling authn/authz, CSRF, TLS verification, or CSP "to make it work".
3. Raw string-built queries or shell commands with external input.
4. Destructive migrations (drop/rename) in the same release as the code change.
5. Admin endpoints without MFA-backed auth and audit logging.
6. Calling vendor SDKs directly from domain/application code.
7. Returning stack traces or internal error details to clients in production.
