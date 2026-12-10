# Where every password, URL and secret lives

If you are asking "where do I put X?", the answer is here.

## 1. The rule

| Kind of value | Lives in | Never in |
|---|---|---|
| Passwords, tokens, API keys | **AWS Secrets Manager** (AWS) or the git-ignored **`.env`** (local) | git, Terraform variables, workflow files, image layers, CI logs |
| Identifiers (account id, role ARNs, bucket, region) | **GitHub repository variables** | (they are not secret) |
| Service-to-service URLs | **Environment variables** set by each runtime | code |

## 2. Local (Docker Compose)

`make secrets` creates `.env` with fresh random values. You edit one thing by hand: `GROQ_API_KEY` (a free key from console.groq.com).

| `.env` key | What it is |
|---|---|
| `POSTGRES_PASSWORD` | Database **admin** password. Used by Postgres itself and by `db-bootstrap`. **Never given to the api.** |
| `APP_DB_PASSWORD` | Password for the app's own login `certforge_app`. `db-bootstrap` creates the login with it; the api logs in with it. |
| `JWT_SECRET`, `INTERNAL_KEY` | JWT signing key; shared api-to-tutor key |
| `GROQ_API_KEY` | **Yes** for the default provider (`TUTOR_PROVIDER=groq`). Optional `GROQ_MODEL` (default `openai/gpt-oss-20b`). |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Only for `TUTOR_PROVIDER=custom` (OpenRouter, Gemini's compatible endpoint, ...) |

The DB password reaches the code through `docker-compose.yml` (`api:` and `db-bootstrap:` -> `PGPASSWORD`), and is read in `services/api/src/db.js` (`buildPgConfig`).

## 3. AWS Secrets Manager (created by `infra/`)

Names are `certforge/<environment>/...`. **You only ever type a value for `llm` (the tutor's model key).**

| Secret | JSON keys | Created by | Becomes |
|---|---|---|---|
| `certforge/dev/db/app` | `username`, `password`, `host`, `port`, `dbname` | Terraform | api: `PGUSER` `PGPASSWORD` `PGHOST` `PGPORT` `PGDATABASE` |
| `certforge/dev/app` | `JWT_SECRET`, `INTERNAL_KEY` | Terraform | api: both. tutor: `INTERNAL_KEY` |
| `certforge/dev/redis` | `url`, `host`, `port`, `auth_token` | Terraform, **only when `enable_redis = true`** | api + tutor: `REDIS_URL` (= `url`, a `rediss://` URL). With Redis off the secret does not exist and the app counts rate limits per container. |
| `certforge/dev/llm` | `GROQ_API_KEY` (or `LLM_API_KEY`) | **you** | tutor: the same-named env var. Only these two keys are passed on. Provider and model come from `tutor_provider` / `tutor_model` in `dev.tfvars`. |
| `rds!db-...` (RDS-managed) | `username`, `password` | RDS | **bootstrap step only**: `DB_ADMIN_USER`, `DB_ADMIN_PASSWORD` |

The **bootstrap** step runs the api image with `node src/bootstrap.js` and receives:

| Env var | Source |
|---|---|
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | the `db/app` secret (the login to create) |
| `DB_ADMIN_USER`, `DB_ADMIN_PASSWORD` | the RDS master secret (`terraform output db_master_secret_arn`) |
| `PGSSLMODE` | `require` (or `verify-full`; the RDS CA bundle is already in the image) |

Because the master secret is encrypted with the database's customer-managed KMS key, the role running bootstrap needs **`secretsmanager:GetSecretValue` on that secret AND `kms:Decrypt` on the key** (`terraform output db_kms_key_arn`).

**Setting the one manual secret:**

```bash
aws secretsmanager put-secret-value --secret-id certforge/dev/llm \
  --secret-string '{"GROQ_API_KEY":"gsk_..."}'
```

**Rotating the app's database password:** `terraform taint 'module.secrets.random_password.db_app'` -> `terraform apply` -> re-run the bootstrap step (it runs `ALTER ROLE ... PASSWORD`) -> restart the api. The api reads its secret at start, so a restart is required.

## 4. Service URLs

| Variable | Read by | Compose | EC2 | EKS |
|---|---|---|---|---|
| `API_HOST` / `API_PORT` | **web** (nginx) | `api` / `8080` | `api` / `8080` | `api` / `8080` (cluster DNS) |
| `TUTOR_URL` | api | `http://tutor:8083` | `http://tutor:8083` | `http://tutor:8083` |
| `REDIS_URL` | api, tutor | `redis://redis:6379` | from the `redis` secret, if it exists | from the `redis` secret, when `redis.enabled` |
| `TRUST_PROXY` | api | `1` (nginx) | `2` (load balancer + nginx) | `2` (load balancer + nginx) |

`TRUST_PROXY` decides which `X-Forwarded-For` entry is the real client IP. Get it wrong and the login rate limit either never triggers or locks everyone out together.

On EC2 these are set in `deploy/ec2/deploy.sh` (it writes the env files from Secrets Manager into `/run/certforge`, which is memory-only). On EKS they are set in the chart's Deployments (`deploy/k8s/certforge/templates/`).

## 5. GitHub repository variables

Run `terraform output github_actions_variables` in **`infra/bootstrap`** (the CI roles live there, so they survive a destroy) and paste each pair (Settings -> Secrets and variables -> Actions -> **Variables**):

`AWS_REGION`, `ECR_REGISTRY`, `TF_STATE_BUCKET`, `AWS_ROLE_ARN_BUILD`, `AWS_ROLE_ARN_PLAN`, `AWS_ROLE_ARN_APPLY`, `AWS_ROLE_ARN_DESTROY`, and optionally `ALERT_EMAIL`.

There are **no GitHub secrets and no AWS access keys**: authentication is OIDC. The one-time Environment and branch-protection settings are in `docs/CICD.md`.

## 6. Terraform inputs

| File | Holds | Committed? |
|---|---|---|
| `infra/envs/dev/dev.tfvars` | cost knobs (NAT, DB class, Multi-AZ, deletion protection, ECR force-delete) | yes |
| `infra/envs/dev/terraform.tfvars` | `region`, `alert_email` | **no** (copy from `.example`) |
| `infra/envs/dev/backend.hcl` | state bucket, key, region (only for running Terraform from your laptop; CI passes these on the command line) | **no** (copy from `.example`) |
| `infra/bootstrap/terraform.tfvars` | `region`, `bucket_name`, `github_org`, `github_repo` | **no** (copy from `.example`) |

## On EKS

Nothing new to type except where noted. The same secrets are used; they reach pods differently.

| What | Where it lives | Who creates it |
|---|---|---|
| `GROQ_API_KEY` | Secrets Manager `certforge/dev/llm` (a placeholder is created; you replace it with `put-secret-value`) | **you** |
| Database login, JWT secret, internal key | Secrets Manager (`db/app`, `app`), generated by Terraform | Terraform |
| Database **admin** secret | the RDS-managed secret | RDS; readable only by the bootstrap Job's service account |
| How a pod gets a secret | the chart's `SecretProviderClass` maps Secrets Manager values to a Kubernetes Secret, read as env vars; each pod uses its **own** IRSA role | the chart + `infra/eks/irsa.tf` |
| Image registry, tag, account id, region, admin secret ARN | Helm values, set by the deploy workflow with `--set-string` | the workflow |
| Tutor provider and model on EKS | chart values `tutor.provider` / `tutor.model` (defaults: `groq`, `openai/gpt-oss-20b`) | edit `deploy/k8s/certforge/values.yaml` |
| `EKS_CLUSTER_NAME`, `AWS_ROLE_ARN_DEPLOY_EKS` | GitHub repository **variables** | you |
| `infra/eks/terraform.tfvars`, `backend.hcl` | `region`, `state_bucket` (+ optional `kubernetes_version`, `api_allowed_cidrs`) | you (copy from `.example`) |

After changing a secret, restart the pods that use it: `kubectl -n certforge rollout restart deploy/tutor deploy/api` (the CSI driver rotates the Kubernetes Secret, but environment variables are read only at start).

