# CI/CD: how the GitHub workflows fit together

## The picture

```
 PULL REQUEST ─────▶ ci.yml                          (required checks: must pass to merge)

 MERGE to main ───▶ pipeline.yml
 or a v* tag            ├─ ci.yml      same checks, called as a reusable workflow
                        ├─ build.yml   needs: ci. Build, scan, push to private ECR, tagged by git SHA
                        ├─ deploy.yml  needs: build. Only on main, and only once APP_URL is set. (EC2)
                        └─ deploy-eks.yml  needs: build. Only on main, and only once EKS_CLUSTER_NAME is set. (EKS)
                                       Publishes the version, rolls it out one instance at a time, smoke-tests it

 MANUAL BUTTON ───▶ terraform.yml           plan; optionally apply after approval (Environment "dev")
 MANUAL BUTTON ───▶ terraform-destroy.yml   type "destroy dev"; plan; approval (Environment "dev-destroy"); destroy
```

**Split by concern, ordered by `needs`.** There are five small workflow files instead of one large one because they have different triggers, permissions and approval rules. Ordering comes from `pipeline.yml`, which does no work itself: it calls `ci.yml`, then `build.yml`, and `needs:` guarantees a failure stops everything after it.

## The workflows

| File | Trigger | What it does |
|---|---|---|
| `ci.yml` | every pull request; also called by `pipeline.yml` | unit + contract tests; the api against a real PostgreSQL; build and Trivy-scan all 3 images; start the whole stack in Docker and run the 14-step smoke test **including the tutor stream, through a fake Groq-compatible model**; Terraform `fmt` and `validate`; Checkov (informational) |
| `build.yml` | called by `pipeline.yml` only | log in to AWS through OIDC; skip if the SHA tag already exists (ECR tags are immutable, so a re-run must be safe); build; **scan before push**; push; add a version tag on `v*` releases |
| `deploy.yml` | called by `pipeline.yml` only | check the images exist; publish the version to SSM; run the deploy script on each instance through SSM Run Command (one at a time, stop on the first failure); smoke-test the public URL. See `docs/DEPLOY-EC2.md`. |
| `deploy-eks.yml` | called by `pipeline.yml` only | check the images exist; connect to the cluster through an IAM role mapped to a namespace-scoped Kubernetes Role; `helm upgrade --install --atomic` (the bootstrap Job runs first as a hook); wait for the load balancer; smoke-test. See `docs/DEPLOY-EKS.md`. |
| `pipeline.yml` | push to `main`, `v*` tags | the ordered chain `ci -> build -> deploy` |
| `terraform.yml` | **manual only** | plan on every run; apply only if you tick the box, and only after you approve |
| `terraform-destroy.yml` | **manual only** | guarded destroy of the dev environment |
| `dependabot.yml` (config) | weekly | PRs for out-of-date packages, base images, providers and Actions |

### Why Terraform is manual
Infrastructure changes are rare and high-impact, so automatic apply on merge is the riskier default. A button plus an approval means a person always chooses the moment. The cost is drift: you can merge infra code and forget to apply it. A scheduled read-only plan could flag that later. CI still checks Terraform formatting and validity on every PR, with no AWS access.

### How the AWS login works (no stored keys)
```
 1. The job asks GitHub for a token ("id-token: write").
 2. GitHub signs it: "repo YOU/certforge, branch main" or "..., environment dev".
 3. The job sends it to AWS STS.
 4. AWS checks it against the role's trust policy (infra/modules/github-oidc).
 5. Match: AWS returns temporary credentials (about an hour). No match: refused.
```
A job on another branch or repo gets nothing. The `apply` and `destroy` roles can only be assumed by jobs running inside their Environment, which is where the human approval lives.

## One-time GitHub setup (checklist)

**1. Repository variables** (Settings -> Secrets and variables -> Actions -> **Variables**). Run `terraform output github_actions_variables` in `infra/bootstrap` and paste each pair:
`AWS_REGION`, `ECR_REGISTRY`, `TF_STATE_BUCKET`, `AWS_ROLE_ARN_BUILD`, `AWS_ROLE_ARN_PLAN`, `AWS_ROLE_ARN_APPLY`, `AWS_ROLE_ARN_DESTROY`, `AWS_ROLE_ARN_DEPLOY_EKS`, `AWS_ROLE_ARN_DEPLOY`, and optionally `ALERT_EMAIL`. After the first `infra/eks` apply, also add **`EKS_CLUSTER_NAME`** (it switches EKS deploys on). After the first `envs/dev` apply with the EC2 runtime, also add **`APP_URL`** (`terraform output app_url`): its presence is what switches deploying on. There are no GitHub *secrets*.

**2. Environments** (Settings -> Environments)

| Environment | Required reviewers | Deployment branches |
|---|---|---|
| `dev` | you (optional if you are solo, but keep the Environment: the IAM role trusts it) | `main` only |
| `dev-destroy` | **you (required)** | `main` only |

If "prevent self-review" is on, a solo developer cannot approve their own run, so leave it off.

**3. Branch protection** (Settings -> Rules -> Rulesets, target `main`). This is the real gate on code reaching `main`:
* Require a pull request before merging.
* Require status checks to pass, and select these (names exactly as they appear on a PR):
  `unit + contract tests`, `api against a real PostgreSQL`, `EC2 deploy script (shellcheck + tests)`, `Kubernetes manifests (helm + kubeconform + policy checks)`, `terraform fmt + validate (infra/eks)`, `build + scan web`, `build + scan api`, `build + scan tutor`, `compose stack + end-to-end smoke`, `terraform fmt + validate (infra/bootstrap)`, `terraform fmt + validate (infra/envs/dev)`.
* Block force pushes. (Checkov stays optional while its findings are triaged.)

**4. First apply** (once, from your laptop): `infra/bootstrap`, see `infra/README.md`.

**5. Prove it works with no risk:** Actions -> terraform -> Run workflow with **apply unchecked**. A green plan means OIDC, the roles, the state bucket and the variables are all wired correctly.

## Honest limits

* **None of these workflows has run on GitHub.** I linted all five with `actionlint` and tested everything they call locally, but reusable-workflow permissions and the OIDC trust conditions are the classic places for a first-run failure. Expect one round of fixes.
* **The apply role is a first draft** (scoped, but built from reading the code, not from CloudTrail evidence).
* **Actions are pinned by version tag**, not by commit SHA. SHA pinning protects against a re-pointed tag.
* **The apply job plans again before applying**, so what is applied can differ from the plan you approved if AWS changed in between. Storing and applying the exact saved plan would close that gap, but the plan file contains generated passwords and would need to live in the encrypted state bucket, not a GitHub artifact.
* **Deploys to dev automatically on merge**, with no approval gate. A production environment with a reviewer would be the next step.
* **The streaming check measures timing.** It cannot tell a buffering proxy from a model that answers instantly, so the CI fake model answers slowly on purpose. (I also found that nginx in this setup streams small events even with buffering on, so the check guards the whole path rather than one directive.)

## How to explain this in a minute

"Pull requests run the full test suite, a real-database integration test, image scans and a Docker end-to-end smoke test, and all of those must pass before merge. A merge runs one ordered pipeline: CI, then build, scan and push to private ECR, tagged with the git SHA so tags are immutable. GitHub never holds AWS keys: it uses OIDC to assume short-lived roles. Infrastructure changes are manual: a plan on demand, and an apply or destroy only after a typed confirmation and a reviewer's approval, using narrowly scoped roles. The CI identities live in a separate stack, so destroying the environment cannot delete the credentials that run the destroy."
