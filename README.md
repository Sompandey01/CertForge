<div align="center">

# Certforge

**A self-hosted study platform for AZ-104, SAA-C03 and KCNA, with a free AI tutor, built to run on AWS (EC2 or EKS) behind a scanned, tested CI/CD pipeline.**

[![Node.js](https://img.shields.io/badge/Node.js-20-339933.svg)](services/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1.svg)](services/api/src/migrations/)
[![Terraform](https://img.shields.io/badge/IaC-Terraform-7B42BC.svg)](infra/)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-EKS%201.35-326CE5.svg)](deploy/k8s/)
[![Helm](https://img.shields.io/badge/Helm-chart-0F1689.svg)](deploy/k8s/certforge/)
[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-orange.svg)](.github/workflows/ci.yml)

</div>

---

## Contents

1. [Overview](#overview)
2. [Project tiers](#project-tiers)
3. [Architecture](#architecture)
4. [CI/CD pipeline](#cicd-pipeline)
5. [Security](#security)
6. [Technology stack](#technology-stack)
7. [Run it locally](#run-it-locally)
8. [Deploy to AWS](#deploy-to-aws)
9. [Configuration reference](#configuration-reference)
10. [Repository layout](#repository-layout)
11. [How the database is set up](#how-the-database-is-set-up)
12. [Editing the content](#editing-the-content)
13. [The tutor](#the-tutor)
14. [Testing](#testing)
15. [Design decisions](#design-decisions)
16. [Status and known limits](#status-and-known-limits)

---

## Overview

Certforge is a study app for three cloud certifications. A learner starts as a guest (no signup, and the account is upgraded in place if they register), then works through:

* **422 flashcards** on a spaced-repetition schedule, with leech detection for cards that keep failing
* **207 exam-style questions**, graded on the server so the correct answers never reach the browser during a mock exam
* **A 75-day roadmap** with **182 CLI commands**
* **An AI tutor** that knows the learner's weakest domain and the roadmap days that cover it
* **A readiness score** per exam, computed from everything they have done

The repository also holds everything needed to go from a `git push` to a running deployment on AWS:

| You push | What happens automatically |
|---|---|
| Application code | Unit, contract and real-PostgreSQL tests; image build and vulnerability scan; a smoke test against a fake model; images pushed to ECR; a rolling deploy with automatic rollback |
| Helm chart or Kubernetes manifests | Lint, validation against the Kubernetes schemas, and a set of security and reliability policy checks |
| Terraform | Format and validity checks and a `checkov` scan. **Applying is a deliberate, manual step** |

> **Read [Status and known limits](#status-and-known-limits) before relying on the AWS parts.** Everything is validated offline; nothing has been applied to a real AWS account yet.

```bash
make secrets      # generate .env
make up           # build and start everything (Docker Compose)
make smoke        # end-to-end check against the running stack
open http://localhost:8000
```

## Project tiers

The platform is built in layers. Each has one job and a home in the repository.

| Tier | Responsibility | Components | Where it lives |
|---|---|---|---|
| **1. Edge** | Public entry and health checks | Application Load Balancer; nginx (`web`) with a strict Content Security Policy | `web/`, `infra/modules/ec2-app`, `deploy/k8s/certforge/templates/ingress.yaml` |
| **2. Application** | Accounts, content, progress, readiness scoring, tutor gateway | `api`: Express on Node 20 | `services/api/` |
| **3. Data** | User data only | RDS PostgreSQL 16, Multi-AZ; optional Redis for shared rate-limit counters | `infra/modules/rds`, `services/api/src/migrations/` |
| **4. AI** | The tutor | `tutor` service calling an OpenAI-compatible model API (Groq's free tier by default) | `services/tutor/` |
| **5. Identity and secrets** | Who may do what | GitHub OIDC (no stored keys), scoped IAM roles, IRSA, Secrets Manager, KMS | `infra/bootstrap`, `infra/modules/github-oidc`, `infra/eks/irsa.tf` |
| **6. Runtime** | Where the containers run | An EC2 Auto Scaling group, or an EKS cluster | `infra/modules/ec2-app`, `infra/eks`, `deploy/` |
| **7. Platform (EKS)** | What every workload needs | VPC CNI network policy, Secrets Store CSI driver, AWS Load Balancer Controller, metrics-server | `deploy/k8s/platform/` |
| **8. Observability** | See what is happening | CloudWatch logs and alarms; a `/metrics` endpoint on every service (there are no dashboards yet) | `infra/modules/observability`, `services/*/src/runtime.js` |
| **9. Infrastructure** | The cloud itself | VPC with public, app and data subnets, security groups, RDS, ECR, KMS, an S3 state bucket | `infra/` |
| **10. Delivery** | Build, scan, deploy | GitHub Actions, Trivy, checkov, SSM Run Command, Helm | `.github/workflows/`, `deploy/` |

## Architecture

### Locally

```
 browser ──▶ web (nginx) ──▶ api ──────────▶ PostgreSQL     user data only
                              │  └─────────▶ Redis          rate-limit counters
                              └──▶ tutor ──▶ Groq (free tier), or any OpenAI-compatible API
```

| Container | Port | Job |
|---|---|---|
| **web** | 8000 (the only published port) | Serves the static frontend, sets the CSP, proxies `/api/*` to the api (event streams pass through unbuffered) |
| **api** | 8080 | Accounts and JWTs, the bundled flashcard and question content, per-learner progress, readiness scoring, and the tutor gateway. One process. |
| **tutor** | 8083 | The only thing that talks to a language model, and the only holder of the model credential. No database access. |
| postgres | 5432 | **User data only**: accounts, reviews, attempts, exam history, streaks, roadmap progress |
| redis | 6379 | Rate-limit counters (disposable) |

#### Why two backends
Accounts, content and progress share one database, one authentication boundary and one deploy cadence, so they are one process: splitting them would add network hops without adding isolation. The tutor is separate because it holds the model credential, depends on a slow external service with long-lived streams, and needs its own limits, so a hung model cannot starve the api. What each file does is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

#### Why the content is not in the database
Flashcards, questions, the roadmap and the cheat-sheet are identical for every user and never change at runtime. They ship **inside the api image** as `services/api/src/content/data.json` and are served from memory. The database holds only what is specific to a learner. There is no seed job, no content schema, and nothing to migrate when you add a card.

### On AWS

Two runtimes are built from the same three images. You run one at a time.

```mermaid
flowchart TB
    user([Learner's browser]) -->|HTTP, or HTTPS with a certificate| alb[Application Load Balancer<br/>2 AZs, health check /readyz]

    subgraph runtimes["One runtime at a time"]
        direction TB
        subgraph ec2["EC2: Auto Scaling group, one instance per AZ"]
            direction LR
            e_web[web] --> e_api[api] --> e_tutor[tutor]
        end
        subgraph eks["EKS: namespace certforge, 2 replicas each"]
            direction LR
            k_web[web] --> k_api[api] --> k_tutor[tutor]
        end
    end

    alb --> ec2
    alb --> eks
    e_api --> rds[(RDS PostgreSQL<br/>Multi-AZ, private subnets)]
    k_api --> rds
    e_tutor --> llm[Model API<br/>Groq free tier]
    k_tutor --> llm
    sm[AWS Secrets Manager] -.-> ec2
    sm -.-> eks
    ecr[(ECR<br/>images tagged by git SHA)] -.-> ec2
    ecr -.-> eks
```

The network has three tiers of subnets: the load balancer is the only public entry, the containers run in private subnets, and the database sits in subnets with no route to the internet. Security groups allow exactly one path: load balancer to containers to database.

### How a request flows

```mermaid
sequenceDiagram
    autonumber
    actor L as Learner
    participant A as Load balancer
    participant W as web (nginx)
    participant P as api
    participant D as PostgreSQL
    participant T as tutor
    participant M as Model API (Groq)

    L->>A: HTTP request
    A->>W: forward (health check is GET /readyz)
    W->>P: /api/... (event streams are not buffered)
    P->>D: SQL: accounts, progress
    D-->>P: rows
    opt Tutor question
        P->>D: read the learner's scores
        P->>T: question + exam facts + scores
        T->>M: chat request (the key stays here)
        M-->>T: streamed tokens
        T-->>P: server-sent events
    end
    P-->>W: JSON or event stream
    W-->>A: response
    A-->>L: response
```

The load balancer's health check is `GET /readyz`, which goes web, then api, then the database, so a target is only "healthy" if the whole path works. Every service also exposes `/metrics`.

## CI/CD pipeline

```mermaid
flowchart TB
    push([Push to main, or a pull request]) --> ci
    ci["ci.yml (also runs on every pull request)<br/>unit + contract tests, api against real PostgreSQL<br/>EC2 deploy-script tests, Helm chart lint + schema + policy checks<br/>image build + Trivy scan, compose smoke test with a fake model<br/>terraform fmt + validate, checkov"]
    ci -->|main only| build["build.yml<br/>build, scan, push to ECR<br/>tag = git SHA"]
    build --> depec2["deploy.yml, once APP_URL is set<br/>SSM Run Command, one instance at a time<br/>automatic rollback"]
    build --> depeks["deploy-eks.yml, once EKS_CLUSTER_NAME is set<br/>helm upgrade --atomic<br/>database bootstrap Job runs first"]
    manual([A person clicks a button]) --> tf["terraform.yml<br/>plan, then optional apply<br/>approval on the dev Environment"]
    manual --> destroy["terraform-destroy.yml<br/>type 'destroy dev', approval"]
```

* **No stored cloud credentials.** GitHub authenticates to AWS with short-lived OIDC tokens. There are no GitHub secrets, only repository variables.
* **Separate roles for separate jobs:** build (push images), plan (read-only), apply, destroy, deploy (EC2) and deploy-eks. None of them can create or edit IAM roles.
* **Apply and destroy are manual.** Each needs an approval on its own GitHub Environment, runs only from `main`, and destroy needs a typed confirmation.
* **Images are immutable.** Every image is tagged with the git SHA, so a running pod or instance maps to one commit.
* **Deploys wait for infrastructure.** The deploy jobs are skipped until the repository variable `APP_URL` (EC2) or `EKS_CLUSTER_NAME` (EKS) exists, so a merge before the first apply builds images and nothing else.

Details and the one-time GitHub setup: [`docs/CICD.md`](docs/CICD.md).

## Security

| Does | Does not |
|---|---|
| CSP with no `unsafe-inline` on every response (tested) | Terminate TLS: put an ALB/Caddy in front for anything beyond localhost |
| Exam answers never reach the browser; grading is server-side | Revoke a leaked JWT before expiry (rotate `JWT_SECRET`) |
| bcrypt, constant-time-ish login, rate-limited auth endpoints | Protect against a compromised api process: the app login owns its schema |
| App DB login is least-privilege and cannot touch anything else | Authenticate api to tutor beyond one shared `INTERNAL_KEY` |
| Secrets only in Secrets Manager / `.env`, never in git or images | Replace a pen-test |
| Keeps the tutor's model key server-side only | Keep tutor conversations on your machine: the questions a learner types, plus exam facts and their per-domain scores, are sent to the model provider (Groq by default). No name, email or account id is sent. Groq's data handling is not something I have verified. |

**On AWS**, in addition:

* The CI roles cannot create IAM roles; humans own identity, and the pipeline can only pass or use a role that already exists.
* Instances and Kubernetes nodes accept only IMDSv2 with a hop limit of 1, so a container cannot reach the node's AWS credentials.
* On EKS each workload has its own IRSA role. The api can read the database login, the tutor can read the model key, and **only the bootstrap Job can read the database admin secret**.
* The `certforge` namespace enforces Pod Security `restricted` and starts at default-deny network policy; the chart then allows exactly the paths the application needs.
* The database, Kubernetes Secrets and EBS volumes are encrypted; secrets are never in git, images or CI logs.

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | Plain ES modules (no build step), Three.js (vendored) for the readiness hero |
| Web server | nginx 1.27 (unprivileged image) |
| Backend | Node 20, Express, `pg`, `bcryptjs`, `jsonwebtoken`, `ioredis` |
| Database | PostgreSQL 16 (RDS Multi-AZ on AWS), optional Redis (ElastiCache) |
| AI | An OpenAI-compatible chat API; `openai/gpt-oss-20b` on Groq's free tier by default |
| Containers | Docker Compose locally; Docker on EC2; Kubernetes on EKS (Helm chart) |
| Infrastructure | Terraform / OpenTofu 1.10+, remote state in S3 |
| Kubernetes add-ons | VPC CNI network policy, Secrets Store CSI driver with the AWS provider, AWS Load Balancer Controller, metrics-server |
| CI/CD | GitHub Actions, Trivy, checkov, kubeconform, shellcheck |

## Run it locally

Requirements: Docker with Compose v2, GNU `make`, `openssl`, `curl`. Node 20 only if you want to run the tests. On Windows use WSL2.

```bash
make secrets                  # creates .env with generated passwords
# edit .env: GROQ_API_KEY=gsk_...   (a free key from console.groq.com; without one everything works except the tutor)
make up                       # builds and starts everything
make smoke                    # end-to-end check
```

Open <http://localhost:8000>.

| Command | What it does |
|---|---|
| `make up` / `make down` | Start / stop the stack, keeping data |
| `make nuke` | Stop and delete the database volume |
| `make logs` / `make ps` / `make health` | Watch and check the services |
| `make psql` | A psql shell in the database |
| `make content` | Regenerate the bundled content from the banks you edit |
| `make test` / `make test-db` | Unit and contract tests / the api against a real PostgreSQL |
| `make k8s-test` | Validate the Helm chart without a cluster |
| `make tf-check` | Offline Terraform reference checks |

## Deploy to AWS

| | EC2 | EKS |
|---|---|---|
| Runs as | Docker containers on an Auto Scaling group across 2 AZs | A hardened Helm chart on a managed cluster |
| Deploys by | SSM Run Command, one instance at a time | `helm upgrade --install --atomic` |
| Rolls back | The deploy script restores the previous version | Helm rolls the release back |
| Secrets reach the app via | Files written to memory-only storage | Secrets Store CSI driver, each pod using its own IRSA role |
| Database bootstrap | A one-shot container on the host | A Helm pre-install/pre-upgrade hook Job |
| Good for | The quickest first deployment | Kubernetes depth |

Run one runtime at a time: set `enable_ec2_runtime = false` in `infra/envs/dev/dev.tfvars` when you use EKS.

Start with **[`docs/SETUP-CHECKLIST.md`](docs/SETUP-CHECKLIST.md)** (every value you must set, with tick boxes), then the runbook for your runtime: **[`docs/DEPLOY-EC2.md`](docs/DEPLOY-EC2.md)** (EC2) or **[`docs/DEPLOY-EKS.md`](docs/DEPLOY-EKS.md)** (EKS). Also: [`docs/TUTOR-MODELS.md`](docs/TUTOR-MODELS.md) (the free model, its limits, how to switch), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (what each file does, how KMS and RDS fit together), [`infra/README.md`](infra/README.md) (the Terraform layout).

**Cost.** Both runtimes bill by the hour: roughly $120-135 a month for EC2 and $210-230 for EKS while running (estimates; check current pricing). Use the destroy workflow, or `terraform destroy`, when you are not using it.

## Configuration reference

You type one secret (the model key); everything else is generated. Full detail and rotation steps: [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).

**GitHub repository variables** (Settings, Secrets and variables, Actions, Variables):

| Name | Used for |
|---|---|
| `AWS_REGION`, `ECR_REGISTRY`, `TF_STATE_BUCKET` | Where things live (from the `infra/bootstrap` output) |
| `AWS_ROLE_ARN_BUILD`, `_PLAN`, `_APPLY`, `_DESTROY`, `_DEPLOY`, `_DEPLOY_EKS` | The six OIDC roles (from the same output) |
| `APP_URL` | Switches EC2 deploys on (after the first `envs/dev` apply) |
| `EKS_CLUSTER_NAME` | Switches EKS deploys on (after the first `infra/eks` apply) |
| `ALERT_EMAIL` (optional) | Where alarms are sent |

**Terraform** (each copied from its `.example`, none committed):

| File | Holds |
|---|---|
| `infra/bootstrap/terraform.tfvars` | `region`, `bucket_name`, `github_org`, `github_repo` |
| `infra/envs/dev/terraform.tfvars`, `backend.hcl` | `region`, `alert_email`; the state bucket (laptop runs only) |
| `infra/envs/dev/dev.tfvars` (committed) | Cost knobs: NAT per AZ, database class, Multi-AZ, `enable_redis`, `enable_ec2_runtime`, the tutor's model |
| `infra/eks/terraform.tfvars`, `backend.hcl` | `region`, `state_bucket`, optionally `kubernetes_version` and `api_allowed_cidrs` |

**Application** (local `.env`; on AWS the same values come from Secrets Manager): `GROQ_API_KEY` (you), `GROQ_MODEL`, `TUTOR_PROVIDER` (`groq` or `custom`), `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `JWT_SECRET`, `INTERNAL_KEY` (generated by `make secrets`).

## Repository layout

The repository exactly as it is stored on GitHub: folders first, then files.

```text
certforge/
├── .github/            # CI/CD workflows and dependency updates
├── deploy/             # how the containers are run
├── docs/               # documentation
├── infra/              # Terraform
├── services/           # the application
├── tools/              # scripts used by tests, CI and developers
├── web/                # the frontend and its nginx
├── .dockerignore
├── .env.example        # template for your local settings
├── .gitignore
├── Makefile            # common commands (run: make help)
├── README.md
└── docker-compose.yml  # the local stack
```

Open a folder for everything in it.

<details>
<summary><code>.github/</code></summary>

```text
.github/
├── workflows/
│   ├── build.yml              # build, scan and push the images to ECR
│   ├── ci.yml                 # tests, chart checks, image scan, smoke test, Terraform checks
│   ├── deploy-eks.yml         # helm upgrade --atomic to EKS
│   ├── deploy.yml             # rolling deploy to EC2 through SSM
│   ├── pipeline.yml           # what runs on a push to main: ci, build, deploy
│   ├── terraform-destroy.yml  # manual: destroy the dev environment
│   └── terraform.yml          # manual: plan, then an optional apply
└── dependabot.yml             # dependency update configuration
```

</details>

<details>
<summary><code>deploy/</code></summary>

```text
deploy/
├── ec2/                                    # the EC2 runtime
│   ├── test/
│   │   └── test-deploy.sh                  # tests for deploy.sh with fake aws, docker and curl
│   └── deploy.sh                           # runs on each instance: secrets, pull, bootstrap, swap, rollback
└── k8s/                                    # the Kubernetes runtime
    ├── certforge/                          # the Helm chart
    │   ├── templates/
    │   │   ├── NOTES.txt
    │   │   ├── _helpers.tpl                # shared labels and hardening
    │   │   ├── api.yaml                    # api Deployment
    │   │   ├── bootstrap.yaml              # database bootstrap Job (a Helm hook)
    │   │   ├── hpa.yaml                    # autoscaling
    │   │   ├── ingress.yaml                # the load balancer (ALB)
    │   │   ├── networkpolicies.yaml        # who may talk to whom
    │   │   ├── pdb.yaml                    # disruption budgets
    │   │   ├── secretproviderclasses.yaml  # Secrets Manager values to pods
    │   │   ├── serviceaccounts.yaml        # service accounts and their IAM roles
    │   │   ├── services.yaml               # in-cluster addresses
    │   │   ├── tutor.yaml                  # tutor Deployment
    │   │   └── web.yaml                    # web Deployment
    │   ├── Chart.yaml
    │   ├── values.schema.json              # rejects bad values (the latest tag, a bad account id)
    │   └── values.yaml                     # defaults, documented
    ├── platform/                           # cluster add-ons and guardrails (applied by a person)
    │   ├── install.sh                      # installs the add-ons
    │   ├── namespace.yaml                  # namespace, Pod Security, quota, default-deny, RBAC
    │   └── versions.env                    # pinned add-on chart versions
    └── test/                               # validation without a cluster
        ├── check-manifests.py              # security and reliability policy checks, with a self-test
        └── validate.sh                     # lint, render, schema validation, policy checks
```

</details>

<details>
<summary><code>docs/</code></summary>

```text
docs/
├── ARCHITECTURE.md     # what each file does, the database connection, the keys
├── CICD.md             # the pipelines and the GitHub setup
├── CONFIGURATION.md    # every setting, where it lives, how to rotate it
├── DEPLOY-EC2.md       # the EC2 runtime and how a deploy works
├── DEPLOY-EKS.md       # the EKS cluster, the chart and the pipeline
├── SETUP-CHECKLIST.md  # a tick-box list of everything to set up
└── TUTOR-MODELS.md     # the free model, its limits, how to switch
```

</details>

<details>
<summary><code>infra/</code></summary>

```text
infra/
├── bootstrap/                                 # the foundation, applied once by hand
│   ├── github-oidc.tf
│   ├── instance-role.tf
│   ├── outputs.tf
│   ├── state-bucket.tf
│   ├── terraform.tfvars.example
│   ├── variables.tf
│   └── versions.tf
├── eks/                                       # the Kubernetes cluster layer, applied by hand
│   ├── policies/                              # IAM policy for the load balancer controller
│   │   └── aws-load-balancer-controller.json
│   ├── access.tf
│   ├── backend.hcl.example
│   ├── cluster.tf
│   ├── data.tf
│   ├── irsa.tf
│   ├── network.tf
│   ├── nodes.tf
│   ├── outputs.tf
│   ├── terraform.tfvars.example
│   ├── variables.tf
│   └── versions.tf
├── envs/
│   └── dev/                                   # the environment: wires the modules together
│       ├── backend.hcl.example
│       ├── dev.tfvars                         # committed cost knobs
│       ├── main.tf
│       ├── outputs.tf
│       ├── terraform.tfvars.example
│       ├── variables.tf
│       └── versions.tf
├── modules/                                   # reusable pieces
│   ├── aurora/                                # an optional Aurora database, unused
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   └── variables.tf
│   ├── ec2-app/                               # the EC2 runtime
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   ├── user-data.sh.tftpl
│   │   └── variables.tf
│   ├── ecr/                                   # image repositories
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   └── variables.tf
│   ├── elasticache/                           # optional Redis
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   ├── variables.tf
│   │   └── versions.tf
│   ├── github-oidc/                           # GitHub-to-AWS trust and its roles
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   ├── policies.tf
│   │   └── variables.tf
│   ├── instance-role/                         # the EC2 instances' role
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   └── variables.tf
│   ├── network/                               # VPC and subnets
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   └── variables.tf
│   ├── observability/                         # alarms and alerts
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   └── variables.tf
│   ├── rds/                                   # the database and its key
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   └── variables.tf
│   ├── secrets/                               # Secrets Manager secrets
│   │   ├── main.tf
│   │   ├── outputs.tf
│   │   ├── variables.tf
│   │   └── versions.tf
│   └── security-groups/                       # every network rule
│       ├── main.tf
│       ├── outputs.tf
│       └── variables.tf
└── README.md                                  # the layout, the modules, the security groups
```

</details>

<details>
<summary><code>services/</code></summary>

```text
services/
├── api/                                 # accounts, content, progress, tutor gateway
│   ├── content-src/                     # the card and question banks you edit
│   │   ├── d_aws_cards.js
│   │   ├── d_aws_rest.js
│   │   ├── d_az.js
│   │   ├── d_kcna_cards.js
│   │   ├── d_kcna_rest.js
│   │   ├── generate-content.cjs         # turns the banks into data.json
│   │   └── ids.lock.json                # guards stable content ids
│   ├── src/
│   │   ├── content/
│   │   │   ├── data.json                # generated content (never hand-edited)
│   │   │   ├── routes.js
│   │   │   ├── search.js
│   │   │   └── store.js
│   │   ├── migrations/                  # database migrations
│   │   │   └── 0001_init.sql
│   │   ├── progress/
│   │   │   ├── routes.js
│   │   │   ├── scoring.js
│   │   │   └── srs.js
│   │   ├── app.js
│   │   ├── auth.js
│   │   ├── bootstrap.js                 # one-time database admin step
│   │   ├── config.js
│   │   ├── db.js
│   │   ├── index.js
│   │   ├── lib.js
│   │   ├── migrate.js
│   │   ├── ratelimit.js
│   │   ├── runtime.js
│   │   └── tutor-proxy.js
│   ├── test/
│   │   ├── integration/                 # tests against a real PostgreSQL
│   │   │   └── api.integration.test.js
│   │   ├── content.test.js
│   │   ├── db.test.js
│   │   ├── migrate.test.js
│   │   ├── runtime.test.js
│   │   ├── scoring.test.js
│   │   └── srs.test.js
│   ├── .dockerignore
│   ├── Dockerfile
│   ├── package-lock.json
│   └── package.json
└── tutor/                               # the only component that talks to a model
    ├── src/
    │   ├── providers/                   # Groq preset and a generic one
    │   │   ├── custom.js
    │   │   ├── groq.js
    │   │   ├── index.js
    │   │   └── openai-compatible.js
    │   ├── history.js
    │   ├── index.js
    │   ├── lib.js
    │   ├── limits.js
    │   ├── prompt.js
    │   ├── provider-errors.js
    │   └── runtime.js
    ├── test/
    │   ├── custom.test.js
    │   ├── groq.test.js
    │   ├── history.test.js
    │   ├── limits.test.js
    │   ├── prompt.test.js
    │   └── providers.test.js
    ├── Dockerfile
    ├── package-lock.json
    └── package.json
```

</details>

<details>
<summary><code>tools/</code></summary>

```text
tools/
├── check-runtime-sync.js  # keeps the two runtime.js copies identical
├── contract-test.js       # every frontend call has a backend route
├── fake-llm.mjs           # a fake model for tests
├── smoke.js               # end-to-end check
└── tf-static-check.py     # offline Terraform reference check
```

</details>

<details>
<summary><code>web/</code></summary>

```text
web/
├── css/
│   └── app.css
├── js/                        # the app, its libraries and one file per screen
│   ├── lib/
│   │   ├── api.js
│   │   ├── dom.js
│   │   ├── hero3d.js
│   │   ├── security.js
│   │   └── store.js
│   ├── views/
│   │   ├── account.js
│   │   ├── cards.js
│   │   ├── exam.js
│   │   ├── home.js
│   │   ├── quiz.js
│   │   ├── reference.js
│   │   ├── roadmap.js
│   │   ├── stats.js
│   │   └── tutor.js
│   └── app.js
├── test/
│   ├── nginx-headers.test.js
│   └── security.test.js
├── vendor-deps/               # Three.js pinned through a lockfile
│   ├── package-lock.json
│   └── package.json
├── 05-dns-resolver.envsh
├── Dockerfile
├── index.html
├── nginx.conf.template
└── package.json
```

</details>

## How the database is set up

The api creates its own tables at startup, as its own database login. That login cannot be created by the api itself, so one small admin step does it, once per environment:

```
admin (RDS master / local superuser) ──▶ bootstrap.js ──▶ creates login `certforge_app` + schema `progress` owned by it
certforge_app                        ──▶ index.js     ──▶ runs migrations, serves traffic
```

* `make bootstrap` runs the admin step locally (Compose runs it automatically as `db-bootstrap`).
* The api is never given the admin password, and its login cannot create roles, databases, or objects outside its own schema (this is tested).
* Re-running bootstrap is safe, and is how a rotated app password is applied.
* Migrations are numbered, checksummed and serialised by a Postgres advisory lock, so several replicas starting at once cannot race. Editing an applied migration is an error; write a new one.

## Editing the content

```bash
$EDITOR services/api/content-src/d_kcna_cards.js   # append cards at the END of the list
make content                                       # regenerates data.json
```

Card and question **ids are stable**, because review history is keyed on them. Each track owns an id range, ids come from position in the list, and `ids.lock.json` records every id ever issued. Inserting or reordering is refused unless you pass `--accept-changes`. A test fails if `data.json` and the lock disagree.

## The tutor

`buildSystemPrompt()` is a pure function of (exam facts, learner scores). The api assembles both (facts from the bundled content, scores from the database) and sends them in the request body, so the tutor needs no database or service discovery. Output is rendered by `mdSafe()`, which escapes first and emits only a fixed allowlist of attribute-free tags. Default model: **`openai/gpt-oss-20b` on Groq's free plan** (see `docs/TUTOR-MODELS.md`: the free quota is small and shared, so history is trimmed and each learner gets 25 questions a day). Limits: 20 questions a minute at the api, plus 10 a minute and a per-learner daily allowance inside the tutor (shared through Redis, with a per-process fallback that never means "no limit").

## Testing

```bash
make install && make test      # unit tests + route contract + runtime.js sync (no containers)
make test-db                   # api against a real PostgreSQL (TEST_PG_* variables; CI runs it)
make smoke                     # end-to-end journey against a running stack (SMOKE_TUTOR_STREAM=1 adds the tutor stream)
bash deploy/ec2/test/test-deploy.sh   # the EC2 deploy script, with fake aws/docker/curl
make k8s-test                  # Helm chart: lint, render, Kubernetes schemas, policy checks, refusals, rule self-test
make tf-check                  # Terraform references, with no registry or AWS access
```

CI runs all of these on every pull request, plus image scans and `terraform validate`. The policy checks have a **self-test**: it breaks the rendered chart in 16 deliberate ways and fails if any rule misses.

## Design decisions

* **Two services.** Accounts, content and progress share one database, one key and one deploy cadence, so they are one process. The tutor is separate because it holds the model credential and depends on a slow external service.
* **Content ships in the image, not the database.** It is identical for everyone and never changes at runtime, so the database holds user data only.
* **The pipeline cannot create IAM roles.** A pipeline that can is one typo from granting itself anything. Humans apply identity (`infra/bootstrap`, `infra/eks`); the pipeline can only use or pass roles that already exist.
* **Platform and application are separate layers.** The cluster is applied by hand; the pipeline deploys into one namespace with a Role that grants only what `helm upgrade` needs.
* **Secrets stay out of git, images and CI.** Secrets Manager is the source of truth; instances and pods fetch values with their own scoped roles. GitHub holds identifiers, never credentials.
* **Immutable image tags, atomic deploys.** A tag is a git SHA; a failed rollout rolls itself back.
* **Ready means the whole path works.** `/readyz` goes through the database. The Auto Scaling group uses EC2 health checks, so a database failover cannot make it terminate healthy instances.
* **Hardened by default, and the policy is tested.** Non-root, read-only containers, default-deny networking and Pod Security `restricted`, with checks that fail the build if a rule is broken.
* **A free model, with a protected quota.** History is trimmed, answers are capped, each learner has a daily allowance, and a used-up quota shows one plain sentence.
* **Validate everything you can offline, and say what you could not.** Schemas, linters, policy checks and a Terraform reference checker run without a cloud account.

## Status and known limits

**Verified.** Unit, contract and real-PostgreSQL tests; the full stack through nginx with a fake model; the EC2 deploy script against fake `aws`/`docker`/`curl`; the Helm chart against Kubernetes 1.35 schemas and the policy checks; Terraform formatting and references; and the workflows with `actionlint` and `shellcheck`.

**Not verified.** **Nothing has been applied to a real AWS account.** Expect a few `AccessDenied` fixes on the first apply of the IAM policies. Also unverified: real RDS, Auto Scaling, load balancer and EKS behaviour; the Secrets Store CSI driver's handling of an empty value; Docker features such as `--read-only` on a real host; and calls to the real Groq API. Detailed lists: [`docs/DEPLOY-EC2.md`](docs/DEPLOY-EC2.md), [`docs/DEPLOY-EKS.md`](docs/DEPLOY-EKS.md).

* The scaled exam score is an approximation; use the trend, not the number.
* Search over the bundled content is simple term matching with light stemming, not PostgreSQL full-text search.
* Question banks are practice material written against published skills outlines, not real exam items.
* Small and free models are good at definitions and comparisons, not at exact service limits; the prompt tells the tutor to say so. The free Groq quota is roughly 75-150 questions a day across all users.
* Single-host Compose has no TLS and no backups. On AWS, RDS provides automated backups and Multi-AZ.
* The AWS deployments serve **HTTP only** until you attach a certificate (`certificate_arn` for EC2, `ingress.certificateArn` for EKS), so the login token is not encrypted in transit until then.
* Observability is limited to logs, alarms and `/metrics` endpoints: there are no Prometheus or Grafana dashboards, no node autoscaler (the node group is a fixed size) and no admission-policy engine beyond Pod Security.
