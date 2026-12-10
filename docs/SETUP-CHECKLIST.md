# Setup checklist

Tick each box as you go. Every value you type is listed here. Anything not listed is generated for you (database passwords, JWT secret, internal key).

Use **the same AWS region everywhere**. A mismatch is the most common first-run error.

## A. Accounts and tools
- [ ] AWS account, and the AWS CLI configured on your laptop (`aws configure sso`, then `export AWS_PROFILE=<name>`). The first Terraform run needs permission to create IAM roles and an S3 bucket.
- [ ] Terraform 1.10+ installed
- [ ] Docker and Node 20+ installed (for local runs)
- [ ] GitHub repository created and the code pushed
- [ ] **Groq account and API key**: sign in at console.groq.com, then API Keys -> Create. The key starts with `gsk_` and is shown once. (The free plan was reported to need no card; confirm at signup.)

## B. Run it locally first
- [ ] `make secrets` (creates `.env` with generated passwords)
- [ ] Open `.env` and set `GROQ_API_KEY=gsk_...`
- [ ] `make up`, then `make smoke`, then open http://localhost:8000
- [ ] Ask the tutor a question. If it says the key was rejected, re-check the value in `.env`.

## C. AWS, once: the foundation (from your laptop)
- [ ] `cd infra/bootstrap && cp terraform.tfvars.example terraform.tfvars`
- [ ] Set in `terraform.tfvars`:
  - [ ] `region` = your region
  - [ ] `bucket_name` = a globally unique name, e.g. `certforge-tfstate-<account-id>`
  - [ ] `github_org` = your GitHub user or organisation
  - [ ] `github_repo` = `certforge`
- [ ] `terraform init && terraform apply`
- [ ] `terraform output github_actions_variables` (keep it open for the next step)

## D. GitHub settings
- [ ] Settings -> Secrets and variables -> Actions -> **Variables**: add each of these from the output above
  - [ ] `AWS_REGION`
  - [ ] `ECR_REGISTRY`
  - [ ] `TF_STATE_BUCKET`
  - [ ] `AWS_ROLE_ARN_BUILD`
  - [ ] `AWS_ROLE_ARN_PLAN`
  - [ ] `AWS_ROLE_ARN_APPLY`
  - [ ] `AWS_ROLE_ARN_DESTROY`
  - [ ] `AWS_ROLE_ARN_DEPLOY`
  - [ ] `ALERT_EMAIL` (optional)
- [ ] Settings -> Environments: create **`dev`** (deploy from `main` only)
- [ ] Create **`dev-destroy`** with yourself as **required reviewer** (deploy from `main` only)
- [ ] Branch protection on `main` with the required checks listed in `docs/CICD.md`

## E. The environment
- [ ] `infra/envs/dev/terraform.tfvars`: copy from `.example`, set `region` (same as above) and `alert_email`
- [ ] Optional: change `tutor_model` in `infra/envs/dev/dev.tfvars` to `openai/gpt-oss-120b`
- [ ] Apply it: GitHub -> Actions -> **terraform** -> Run workflow (tick *apply*, approve when asked), or from your laptop (`backend.hcl` + `terraform apply -var-file=dev.tfvars`)
- [ ] Click the confirmation link AWS emails you (alarm notifications)

## F. The one secret you type
- [ ] Put the model key in Secrets Manager (same region):
```bash
aws secretsmanager put-secret-value --region <region> \
  --secret-id certforge/dev/llm \
  --secret-string '{"GROQ_API_KEY":"gsk_..."}'
```

## G. First deploy
- [ ] Add the GitHub variable **`APP_URL`** = `terraform output app_url` (from `infra/envs/dev`)
- [ ] Push to `main` (or re-run the last pipeline run): CI -> build -> deploy
- [ ] Open the `APP_URL` in a browser
- [ ] Ask the tutor a question

## H. If something fails
- [ ] Session Manager into an instance, then `docker ps`, `docker logs api`, `docker logs tutor`
- [ ] CloudWatch Logs group `/certforge/dev/app`
- [ ] `/var/log/certforge-user-data.log` on the instance
- [ ] Tutor says the quota is used up: expected on a free plan; wait, or see `docs/TUTOR-MODELS.md`

## I. Kubernetes (EKS) instead of EC2: see `docs/DEPLOY-EKS.md`
- [ ] Tools on your laptop: `kubectl`, `helm`, `terraform` 1.10+, `aws`
- [ ] Re-apply `infra/bootstrap` (adds the `deploy_eks` role), then add GitHub variable `AWS_ROLE_ARN_DEPLOY_EKS`
- [ ] In `infra/envs/dev/dev.tfvars` set `enable_ec2_runtime = false` (and `nat_per_az = true` for HA), then apply the base stack
- [ ] `cd infra/eks`; copy `backend.hcl.example` and `terraform.tfvars.example`; set the bucket, region and `state_bucket`
- [ ] `terraform init -backend-config=backend.hcl && terraform apply` (about 15 minutes)
- [ ] `eval "$(terraform output -raw platform_install_env)"`, then from the repo root `make eks-platform`
- [ ] Put the model key in the `certforge/dev/llm` secret (same command as section F)
- [ ] Add GitHub variable `EKS_CLUSTER_NAME` (`terraform output github_variable`)
- [ ] Push to `main`; watch the `deploy-eks` job
- [ ] `kubectl -n certforge get pods,hpa,pdb,networkpolicy`: pods Ready, HPAs with targets
- [ ] Open the load balancer address (`kubectl -n certforge get ingress certforge`)
- [ ] **When done for the day: destroy `infra/eks` first, then the base stack** (it is the expensive part)

## Optional later
- [ ] HTTPS: ACM certificate, then `certificate_arn` in `dev.tfvars`
- [ ] Shared rate limits across containers: `enable_redis = true` in `dev.tfvars`
- [ ] Rotate a secret: see the table at the end of `docs/CONFIGURATION.md`
