# Architecture notes

How the pieces fit together: what each file does, how the application reaches the database, and what the encryption keys protect. To run or deploy it, see [`SETUP-CHECKLIST.md`](SETUP-CHECKLIST.md), [`DEPLOY-EC2.md`](DEPLOY-EC2.md) and [`DEPLOY-EKS.md`](DEPLOY-EKS.md).

## 1. File guide

### `services/api/`: accounts, content, progress and the tutor gateway (one process)

| File | What it does |
|---|---|
| `services/api/src/index.js` | The process. Boot order: validate config, load and validate content, wait for the database, run migrations, and **only then** listen. So `/readyz` is true only when requests can be served. |
| `services/api/src/app.js` | Builds the express app (separate so tests can mount it). Middleware order: request id, shutdown gate, metrics, security headers, then per-route rate limit and authentication. |
| `services/api/src/config.js` | Reads and validates every environment variable once. Refuses to start without a 32+ character `JWT_SECRET`. |
| `services/api/src/auth.js` | Guest, register and login, and JWT signing and verification. The only code that hashes or compares a password. Registering from a guest session upgrades the same row, so progress survives. |
| `services/api/src/db.js` | Builds the connection from `PGHOST`/`PGUSER`/... (not a URL, so unusual passwords are safe), handles `PGSSLMODE`, waits for the database on a cold start. |
| `services/api/src/migrate.js` | The embedded migrator: advisory lock, numbered files, a checksum per applied file, refuses edited history, and refuses to run if bootstrap has not been done. |
| `services/api/src/migrations/0001_init.sql` | The six user-data tables. No extension needed. |
| `services/api/src/bootstrap.js` | The one admin step: create the app login, create schema `progress` owned by it, set its guard rails. Idempotent, and serialised by an advisory lock. Also how a rotated password is applied. |
| `services/api/src/content/data.json` | **Generated.** The 422 cards, 207 questions, 75 roadmap days and 182 commands. Never hand-edited. |
| `services/api/src/content/store.js` | Loads and **validates** the content at boot (unique ids, domains exist, answer indexes in range, weights sum to 1), then serves it: catalogue, exam sampling, grading, tutor context. |
| `services/api/src/content/search.js` | In-memory search: AND-of-terms with light stemming for cards and questions; trigram similarity for commands (`kubectl get po` finds `kubectl get pods`). |
| `services/api/src/content/routes.js` | `/api/content/*`. Exam responses never contain answers. |
| `services/api/src/progress/routes.js` | `/api/progress/*`: due queue, reviews, stars, answers and streaks, drill, exam history, roadmap, summary, wipe. Identity comes from the verified token. |
| `services/api/src/progress/scoring.js` | Readiness. The arithmetic is a pure function (unit tested); the learner's facts come from five small queries. |
| `services/api/src/progress/srs.js` | The spaced-repetition scheduler (a pure function). |
| `services/api/src/tutor-proxy.js` | `/api/tutor/*`. Builds the tutor's context (exam facts and the learner's scores), sends it in the request body, and pipes the answer back chunk by chunk. A missing tutor is a clear message, not a hang. |
| `services/api/src/ratelimit.js` | Fixed-window limiter in Redis, falling back to memory. |
| `services/api/src/runtime.js` | Graceful shutdown (drain, flip `/readyz` to 503) and `/metrics` in Prometheus format. An identical copy lives in the tutor; a check enforces it. |
| `services/api/src/lib.js` | Logging, request ids, error handler, small helpers. |
| `services/api/content-src/d_*.js` | **The banks you edit** to add content. |
| `services/api/content-src/generate-content.cjs` | Turns the banks into `data.json`, assigns stable ids, validates, and **refuses** to write if an existing id would change meaning. |
| `services/api/content-src/ids.lock.json` | A fingerprint of every id ever issued: the mechanical guard behind "append only". |
| `services/api/test/*.test.js` | Unit tests: content, scoring, migration planning, DB config, SRS, runtime. |
| `services/api/test/integration/` | Tests against a real PostgreSQL, including several bootstraps at once. Skipped when no database is configured. |
| `services/api/Dockerfile` | Lockfile install, RDS CA bundle, non-root, tini. One image, two commands: `node src/index.js` (serve) and `node src/bootstrap.js` (the admin step). |

### `services/tutor/`: the only component that talks to a language model

| File | What it does |
|---|---|
| `services/tutor/src/index.js` | The process. **Receives** its context (exam facts and the learner's scores) from the api in the request body, builds the prompt, streams the model's answer as server-sent events, and enforces per-learner limits. It has no database access. |
| `services/tutor/src/prompt.js` | Builds the system prompt from the exam facts and the learner's scores. A pure function, unit tested. |
| `services/tutor/src/history.js` | Trims the conversation to what the free tier's shared token budget allows. |
| `services/tutor/src/limits.js` | Per-minute and per-day limits per learner: shared in Redis when available, per-process otherwise. |
| `services/tutor/src/provider-errors.js` | Turns a provider failure (quota, key, size) into one safe sentence for the learner. |
| `services/tutor/src/providers/openai-compatible.js` | The one adapter: streams chat completions from any OpenAI-compatible API and never shows the model's reasoning. |
| `services/tutor/src/providers/groq.js`, `custom.js` | The two presets: Groq's free tier (the default), and any other compatible API configured by environment variables. |
| `services/tutor/src/providers/index.js` | Picks the provider named by `TUTOR_PROVIDER`. |
| `services/tutor/src/runtime.js`, `lib.js` | Shutdown and metrics (identical to the api's `runtime.js`); logging and helpers. |
| `services/tutor/Dockerfile` | Lockfile install, non-root, tini. |

### `web/`: the frontend and its nginx

`web/index.html`, `web/css/app.css` and `web/js/` (`app.js` is the router; `lib/` holds the API client, DOM helpers, the output sanitiser and the 3D hero; `views/` holds one file per screen). `web/nginx.conf.template` sets the CSP on every path, proxies `/api/` with server-sent events unbuffered, serves `/healthz` and `/readyz`, and re-resolves the upstream per request. `web/05-dns-resolver.envsh` picks the platform's DNS server. `web/Dockerfile` builds on the unprivileged nginx image. `web/vendor-deps/` pins Three.js through an npm lockfile, and `web/test/` holds the CSP and sanitiser tests.

### `infra/` and `deploy/`

| Path | What it does |
|---|---|
| `infra/bootstrap/` | The foundation, applied once by hand: the S3 state bucket, the GitHub OIDC trust with its six roles, and the instances' IAM role. |
| `infra/envs/dev/` | The environment you apply: wires the modules together. `dev.tfvars` holds committed cost knobs; `terraform.tfvars` and `backend.hcl` (git-ignored) hold your personal values. |
| `infra/eks/` | The Kubernetes cluster layer: control plane, nodes, IRSA roles and access. Its own state, applied by hand. |
| `infra/modules/network` | VPC with public, app and data subnets per AZ, a NAT (one, or one per AZ), an S3 endpoint. Data subnets have no internet route. |
| `infra/modules/security-groups` | Every network rule: load balancer to containers to database and cache. |
| `infra/modules/rds` | The database, its KMS key, security group, subnet group and parameter group (sections 2 and 3 below). |
| `infra/modules/elasticache` | Redis with TLS and an auth token. Optional. No snapshots: the data is disposable. |
| `infra/modules/secrets` | The app-login, app, model-key (`llm`) and optional Redis secrets. |
| `infra/modules/ecr` | Three private repositories (web, api, tutor), immutable tags, scan on push. |
| `infra/modules/github-oidc` | GitHub-to-AWS trust: six roles, each pinned to your repository and branch or environment, with scoped policies. |
| `infra/modules/instance-role` | The EC2 instances' role and instance profile. |
| `infra/modules/ec2-app` | The EC2 runtime: load balancer, Auto Scaling group, launch template, alarms. |
| `infra/modules/observability` | SNS alerts, RDS alarms, and an optional Redis alarm. |
| `infra/modules/aurora` | An optional Aurora database. Not used by any environment. |
| `deploy/ec2/` | `deploy.sh`, which runs on each instance (secrets, pull, bootstrap, swap, health check, rollback), and its tests. |
| `deploy/k8s/certforge/` | The Helm chart. |
| `deploy/k8s/platform/` | The namespace with its guardrails, and the cluster add-on install. |
| `deploy/k8s/test/` | Chart validation and the security and reliability policy checks. |

### Root, CI and tools

`docker-compose.yml` (web, api, tutor, postgres, redis, `db-bootstrap`), `Makefile`, `.env.example`; `.github/workflows/` (see [`CICD.md`](CICD.md)); `tools/` (`smoke.js`, `fake-llm.mjs`, `contract-test.js`, `check-runtime-sync.js`, `tf-static-check.py`).

## 2. How the application is connected to RDS

```
                       ONCE per environment                      EVERY deploy
 Terraform ──▶ RDS instance (private data subnets, no inbound rules)
     │            │ creates + encrypts (KMS) ──▶ master secret  rds!db-...  {username, password}
     │
     └─▶ Secrets Manager  certforge/dev/db/app  {username=certforge_app, password=<random>,
                                                   host=<RDS address>, port, dbname}
                │
   BOOTSTRAP    │  PGUSER/PGPASSWORD/PGHOST...  = the app secret      (the login to create)
   (one-shot)   │  DB_ADMIN_USER/PASSWORD       = the master secret   (needs kms:Decrypt)
                ▼
        node src/bootstrap.js ──TLS──▶ RDS:  CREATE ROLE certforge_app ...
                                             CREATE SCHEMA progress AUTHORIZATION certforge_app
                │ exits; the admin password is never given to a long-running process
                ▼
   API          │  PGHOST/PGUSER/PGPASSWORD/... = the app secret ONLY
                ▼
        node src/index.js ──TLS──▶ RDS (as certforge_app): run migrations, then serve
```

* **Network:** the database sits in the data subnets, which have no route to the internet. Its security group has **no ingress rules** of its own; each runtime adds one rule, "allow 5432 from my group": the EC2 runtime through the shared `app` security group, the EKS stack (`infra/eks/network.tf`) through the cluster security group.
* **Credentials:** the api only ever holds the limited app login. The admin password is used by one short-lived step.
* **Encryption in transit:** the parameter group sets `rds.force_ssl = 1`, so the server refuses plaintext. The api uses `PGSSLMODE=require`, or `verify-full` with the RDS CA bundle baked into the image.
* **Failover:** with Multi-AZ, RDS keeps a synchronous standby in a second AZ. If the primary fails, the **same DNS name** is repointed to the standby, typically within a minute or two. During that window connections drop and `/readyz` returns 503; the pool reconnects on its own. The standby serves no reads. It exists for availability only.
* **Backups:** automated daily backups plus transaction logs give point-in-time restore inside the retention window (7 days in dev).
* **Where bootstrap runs:** on EC2, a one-shot container started by `deploy/ec2/deploy.sh` on every deploy; on EKS, a Helm pre-install/pre-upgrade hook Job whose service account is the only one allowed to read the admin secret. Concurrent runs take a PostgreSQL advisory lock, so several instances starting at once cannot race.
* **Rotation:** taint `random_password.db_app`, apply, then deploy. The deploy re-runs bootstrap (which applies the new password) and restarts the containers.

## 3. What KMS is doing here

There are **two customer-managed keys**. One protects the database (created in `infra/modules/rds`, described here). The other encrypts the Kubernetes Secrets stored by the EKS control plane (created in `infra/eks/cluster.tf`, see `docs/DEPLOY-EKS.md`).

**What it protects**

| Protected by the CMK | How |
|---|---|
| The database's disk, automated backups, snapshots and any future replica | RDS asks KMS for a *data key*, encrypts the disk with it, and stores the data key in encrypted form. The CMK itself never leaves KMS. This is **envelope encryption**. |
| The RDS-managed **master secret** in Secrets Manager | `master_user_secret_kms_key_id` points at it |
| Performance Insights data | only when you enable it |

**How it behaves**
* **Rotation:** automatic, yearly (`enable_key_rotation`). KMS keeps old key material to decrypt old data, so nothing is re-encrypted and nothing breaks.
* **Access:** the key policy is the default, which delegates to IAM. To **read the master secret** a principal needs both `secretsmanager:GetSecretValue` on the secret *and* `kms:Decrypt` on this key. The bootstrap step's role gets exactly that (the instance role on EC2, the bootstrap service account's role on EKS). **Forgetting `kms:Decrypt` is the most common reason this step fails with "AccessDenied".** The key ARN is `terraform output db_kms_key_arn`.
* **Deletion:** scheduling deletion has a 14-day waiting period. If the key is actually deleted, **the database and every backup become permanently unreadable**. That is the point of the control and also the risk; deletion protection and a restricted key policy are worth adding before this holds real data.
* **Cost:** about $1 a month for the key, plus a negligible per-request charge.

**What it does *not* protect (be accurate about this on a resume)**

| Data | Key actually used |
|---|---|
| App secrets (`app`, `db/app`, `redis`, `llm`) | the **AWS-managed** `aws/secretsmanager` key (no explicit permission needed, but any principal allowed to call Secrets Manager can read them) |
| Terraform state bucket | SSE-KMS with the AWS-managed `aws/s3` key |
| ElastiCache at-rest data | the service-owned key |
| ECR images | AES-256 (AWS-owned) |

Moving those to the CMK is a legitimate hardening step; the catch is that every reader then also needs `kms:Decrypt`, and cross-region DR needs the key replicated (multi-Region key).

## 4. Known gaps

* Search is simple term matching, not PostgreSQL full-text search.
* Content changes need a redeploy of the api image (CI makes that routine).
* The api's login can create tables in its own schema; that is the deliberate trade for not running a separate migration job.
* One shared `INTERNAL_KEY` between the api and the tutor.
* The Aurora module is unused and unvalidated until you need it.
