# Certforge on EC2

A load balancer in front of an Auto Scaling group across two Availability Zones. Each instance runs three containers (web, api, tutor). Terraform builds the platform; the pipeline deploys the application onto it.

```
                 internet
                    │  80 (443 once you attach a certificate)
              ┌─────▼─────┐   public subnets, 2 AZs
              │    ALB    │   health check: GET /readyz  (web -> api -> database)
              └─────┬─────┘
        ┌───────────┴───────────┐   private app subnets, one instance per AZ
   ┌────▼─────┐            ┌─────▼────┐
   │ instance │            │ instance │   Amazon Linux 2023, Docker, IMDSv2 only
   │ web api  │            │ web api  │   three containers each, images from private ECR
   │ tutor    │            │ tutor    │   logs -> CloudWatch
   └────┬─────┘            └─────┬────┘
        └───────────┬───────────┘
                    ▼  5432, TLS            data subnets: no route to the internet
              RDS PostgreSQL Multi-AZ
```

## 1. How a deploy works

```
 merge to main
   └─ pipeline.yml:  ci ─▶ build ─▶ deploy.yml
                                       1. the three images exist in ECR for this commit?
                                       2. write the version to SSM  /certforge/dev/image-tag
                                       3. SSM Run Command ─▶ /opt/certforge/deploy.sh <tag>   ONE instance at a time
                                       4. smoke test the public URL

 on each instance, deploy.sh:
   read secrets ─▶ memory-only env files ─▶ ECR login + pull ─▶ DB bootstrap (idempotent)
   ─▶ replace containers ─▶ wait for /readyz ─▶ OK: record the version
                                              └▶ FAIL: put the previous version back, exit non-zero
```

* **Zero downtime with two instances.** One at a time means the other keeps serving. With one instance there is a short gap while its containers restart.
* **New and replacement instances need no help.** They read the current version from SSM at boot and start it themselves.
* **Terraform never deploys the app.** It builds the platform (network, load balancer, instances). Application releases are the pipeline's job, so shipping a release never needs infrastructure permissions.
* **Plain `docker run`, not Compose.** Three containers do not need an orchestrator on the host, and it avoids installing and pinning another tool at boot.

## 2. How the app reaches RDS on EC2

```
 Terraform ──▶ secret certforge/dev/db/app  {username=certforge_app, password, host=<RDS>, port, dbname}
 RDS       ──▶ secret rds!db-...            {username, password}        (the admin; encrypted with the KMS key)

 deploy.sh (on the HOST, as the instance role):
   1. read db/app  ─▶ /run/certforge/api.env       (tmpfs: memory only, mode 600)
   2. read master  ─▶ /run/certforge/bootstrap.env (deleted when the step ends)
   3. docker run --rm  <api image>  node src/bootstrap.js     creates certforge_app + schema, then exits
   4. docker run  api  --env-file api.env                     the long-running container: app login ONLY
```

The admin password reaches exactly one throw-away container. The long-running containers never see it, and the instance blocks containers from reaching the instance role at all (IMDSv2 with hop limit 1), so a compromised container cannot fetch it either.

**The trade-off, stated plainly:** the *host* can read the admin secret, because bootstrap runs there. That is what makes `destroy` followed by `apply` self-healing (the empty database is bootstrapped on the next deploy, with no manual step). The stricter alternative is running bootstrap from your laptop through an SSM port forward, which keeps the admin password off the instances. On EKS the bootstrap runs as a Job with its own role and avoids the question.

## 3. Decisions worth being able to explain

| Decision | Why |
|---|---|
| **The instance role is created in `bootstrap`**, not by the pipeline | A pipeline that can create IAM roles can grant itself anything. A human creates this one role once; the pipeline may only *pass* it to instances. |
| **ASG `health_check_type = "EC2"`, not `"ELB"`** | The load balancer's check goes through the API to the database. During a database failover every target would look unhealthy, and with `"ELB"` the group would terminate healthy instances in a panic. With `"EC2"` it replaces only dead instances, and the load balancer alone decides who gets traffic. |
| **Health check path `/readyz`** | `/healthz` only proves nginx is alive. `/readyz` proves web -> api -> database. The api's readiness deliberately ignores the tutor, so a tutor outage does not take the site out of rotation. |
| **Deploy through SSM Run Command, one at a time, `max-errors 0`** | No SSH, no open ports, a built-in audit trail, and a failure on one instance stops the rollout before it reaches the next. |
| **Rolling instance refresh when the launch template changes** | A new AMI or an edited deploy script replaces instances gradually (patching by replacement). |
| **ALB idle timeout 300 s** | Tutor answers stream for a while; the 60-second default would cut them. |
| **Allowed instance types are listed in IAM** | A cost guard: a typo cannot start a very large instance. |
| **HTTP only until you attach a certificate** | HTTPS needs a domain and an ACM certificate. Set `certificate_arn` and the listener switches to redirect + HTTPS. Until then the login token crosses the network unencrypted: fine for a lab, not for real users. |

## 4. File guide

| File | What it does |
|---|---|
| `deploy/ec2/deploy.sh` | Runs on each instance. The sequence above, with a lock so two deploys cannot overlap, and automatic rollback. |
| `deploy/ec2/test/test-deploy.sh` | 26 tests of that script using fake `aws`/`docker`/`curl`: step order, secrets handling, rollback, bootstrap failure. |
| `infra/modules/ec2-app/` | The launch template, Auto Scaling group, ALB, target group, listeners, log group, image-version SSM parameter and three ALB alarms. `user-data.sh.tftpl` is what runs when an instance first boots. |
| `infra/modules/instance-role/` | The instances' IAM role and profile. Created by `bootstrap`. |
| `infra/modules/github-oidc/` | **Changed.** New `deploy` role (can only publish a version and run the deploy command), and a third permissions policy for apply/destroy (launch templates, Auto Scaling, load balancer, passing the one instance role, SSM parameter, log group). |
| `infra/envs/dev/main.tf` | **Changed.** `module "ec2_app"` added at the bottom. |
| `.github/workflows/deploy.yml` | The rollout, called by the pipeline. |
| `.github/workflows/pipeline.yml` | **Changed.** `ci -> build -> deploy`. Deploy runs only on `main`, and only once the repo variable `APP_URL` exists. |
| `services/api/src/bootstrap.js` | **Changed.** Takes a lock, so several instances starting together cannot race on creating the database login. |
| `web/nginx.conf.template` | **Changed.** New `/readyz`. |

## 5. Verified, and not

**Ran and passed**

| Check | Result |
|---|---|
| Unit + contract tests | 47 / 47 |
| Integration tests against real PostgreSQL | 14 / 14, three runs |
| The new "bootstrap under a race" test **fails without the lock** | yes, 3 of 3 runs, so the test is meaningful |
| Deploy script tests (stubbed AWS and Docker) | 26 / 26; `shellcheck` clean |
| Full stack through nginx, including `/readyz` | smoke 15 / 15 |
| Terraform | `fmt` clean; every module call checked against its declared variables; user-data template placeholders match the values passed (12 / 12); the rendered user-data is 8.8 KB (limit 16 KB), valid bash, and embeds the script byte-for-byte |
| IAM policy sizes | largest is about 4.3k of the 6,144-character limit |
| Workflows | `actionlint` clean, including `shellcheck` on every embedded script |

**Not verified. I cannot run these here**
* `terraform validate / plan / apply`, and above all **whether the IAM policy is sufficient**. Creating Auto Scaling groups, launch templates and load balancers touches many permission details. Expect `AccessDenied` on the first apply; each is a one-line fix.
* Real Docker behaviour (`--read-only`, `awslogs`, `--cap-drop ALL`) and the `awslogs` driver using the instance role.
* Amazon Linux 2023 package names (`docker`, `jq`) and the user-data on a real boot.
* SSM Run Command targeting by tag, `MaxConcurrency`, and the OIDC login across reusable workflows.
* A real RDS admin user running the bootstrap (simulated with a non-superuser).

## 6. First deploy, in order

1. **Re-apply `infra/bootstrap`** from your laptop. This adds the instance role and the `deploy` role.
2. Add GitHub repo variable **`AWS_ROLE_ARN_DEPLOY`** (from `terraform output github_actions_variables`).
3. **Apply `infra/envs/dev`** (button or laptop). Instances boot with version `none`, so no containers start yet. Unhealthy targets at this point are expected.
4. Set the model key (a free Groq key from console.groq.com): `aws secretsmanager put-secret-value --secret-id certforge/dev/llm --secret-string '{"GROQ_API_KEY":"gsk_..."}'`
5. Add GitHub repo variable **`APP_URL`** (`terraform output app_url`).
6. **Push to `main`** (or "Re-run all jobs" on the last pipeline run). CI -> build -> deploy runs; the database is bootstrapped, containers start, `/readyz` goes green, the smoke test passes.

**When something is wrong:** Session Manager into an instance, then `/var/log/certforge-user-data.log`, `docker ps`, `docker logs api`, and the CloudWatch log group `/certforge/dev/app`.

## 7. Cost (dev profile; rough estimate, check current pricing)

About **$120-135 a month** while running: the base environment's ~$70-80 (RDS, one NAT, KMS, secrets; Redis off) plus two `t3.small` instances (~$30) and the ALB (~$18, plus usage). Use the destroy button when you are not using it.

## 8. Known gaps

* HTTP only until you add a certificate.
* The IAM policy is a first draft (see above).
* Single environment, no manual approval gate on the deploy yet (dev deploys automatically on merge).
* Instances are replaced, not patched in place; a very small fleet means a rolling replacement can briefly have one instance.
