# Certforge on EKS

The same three containers on Kubernetes. This covers the **cluster**, the **hardened Helm chart**, the **platform add-ons** and the **deploy pipeline**.

```
                    internet
                       │ 80 (443 with a certificate)
                 ┌─────▼─────┐   Application Load Balancer, created from the Ingress by the AWS Load Balancer Controller
                 │    ALB    │   target-type ip: straight to pods.  health check: /readyz  (web -> api -> database)
                 └─────┬─────┘
   ┌───────────────────┴───────────────────┐   EKS cluster (control plane managed by AWS; secrets encrypted with a KMS key)
   │  namespace "certforge"   Pod Security: restricted   default-deny network   quota   │
   │                                                                          │
   │   web ×2 ──8080──▶ api ×2 ──8083──▶ tutor ×2 ──443──▶ model provider    │   nodes: 2 × t3.medium,
   │                     │                                                    │   private subnets, 2 AZs,
   │                     └──5432──▶ RDS PostgreSQL (data subnets)             │   IMDSv2 hop limit 1
   │   HPA · PDB · topology spread · NetworkPolicy · read-only containers     │
   │   bootstrap Job (Helm hook) runs BEFORE every install and upgrade        │
   └──────────────────────────────────────────────────────────────────────┘
        secrets: Secrets Manager ──CSI driver, using each pod's OWN IRSA role──▶ Kubernetes Secret ──▶ env vars
```

## 1. Two layers, two owners

| Layer | What | Applied by | Why |
|---|---|---|---|
| **Cluster** | `infra/eks` (cluster, nodes, IRSA roles, access), `deploy/k8s/platform` (namespace, quota, RBAC, add-ons) | **you, from your laptop** | It needs IAM powers the pipeline deliberately does not have (creating an OIDC provider and roles is a privilege-escalation path). |
| **Application** | `deploy/k8s/certforge` (the Helm chart) | **the pipeline** (`deploy-eks.yml`) | It can only act inside one namespace, and only with the verbs `helm upgrade` needs. |

The pipeline's chain of trust: GitHub OIDC token -> IAM role `certforge-gha-deploy-eks` (may only `eks:DescribeCluster`) -> an EKS **access entry** maps that role to the Kubernetes group `certforge-deployers` -> a namespaced **Role** grants that group specific verbs on specific resources. It cannot create namespaces, change RBAC or quotas, or read Secrets (Helm keeps its release records in ConfigMaps, `HELM_DRIVER=configmap`).

## 2. Decisions worth being able to explain

| Decision | Why |
|---|---|
| **IRSA, one role per workload** | The api pod can read the database secret, the tutor pod can read the model key, neither can read the other's, and the web pod has no AWS identity. Roles are bound to one service account in one namespace. |
| **Secrets Store CSI driver, not secrets in Git** | Secrets Manager stays the source of truth. The driver fetches each value with the *pod's own* role and writes a Kubernetes Secret that the Deployment reads as env vars. |
| **The database admin secret is readable only by the bootstrap Job's service account** | Better than the EC2 design: on EC2 the host could read it; here no long-running pod ever can. |
| **Bootstrap as a Helm pre-install/pre-upgrade hook** | The login and schema exist before the app starts. Its service account, secret mapping and network policy are hooks with a *lower weight*, because on a first install the normal resources do not exist yet when hooks run. A failed Job stops the release before anything else is touched. |
| **Pod Security Admission `restricted`, enforced** | A pod running as root, asking for privileges or lacking a seccomp profile is rejected by the cluster, whatever a manifest says. |
| **Default-deny NetworkPolicy, then exactly the allowed paths** | Mirrors the security groups. Enforced by the VPC CNI's network policy engine, which `infra/eks/cluster.tf` switches on. Without that setting the objects are accepted and silently not enforced. |
| **Read-only root filesystems, all capabilities dropped, non-root, own service account, no API token** | Standard hardening; each is checked by `check-manifests.py`. |
| **`maxUnavailable: 0`, PDBs, zone spread, a `preStop` pause, 40 s grace period** | A rollout, a node drain or a zone failure never removes capacity; the load balancer drains a pod before it stops accepting traffic. |
| **IMDSv2 only, hop limit 1, on the nodes** | Pods cannot reach the node's AWS credentials; they get AWS access only through IRSA. |
| **KMS envelope encryption of Kubernetes Secrets (its own key)** | Secrets in etcd are encrypted with a key you control. |
| **`support_type = STANDARD`** | The cluster upgrades itself at the end of standard support instead of silently entering extended support, which costs six times as much per hour. |
| **`--set-string` for the account id and image tag** | Helm's `--set` turns `123456789012` into a number, and a tag like `1234e567` into a float. The chart's schema caught this during development. |

## 3. File guide

| Path | What it does |
|---|---|
| `infra/eks/cluster.tf` | KMS key, cluster and node-independent IAM, the cluster (private nodes, access-entry auth, logging, STANDARD support) and the add-ons (VPC CNI with network policy on, kube-proxy, CoreDNS). |
| `infra/eks/nodes.tf` | The managed node group: launch template (IMDSv2, hop limit 1, encrypted gp3), node role, rolling replacement one node at a time. |
| `infra/eks/irsa.tf` | The cluster's OIDC provider and four roles: the load balancer controller (the upstream project's policy, unmodified), api, tutor, bootstrap, each scoped to its own secrets. |
| `infra/eks/access.tf` | Who may use the Kubernetes API: extra admins, and the pipeline's role mapped to the `certforge-deployers` group. |
| `infra/eks/network.tf` | Lets the nodes reach the database and cache security groups; tags the subnets for the load balancer controller. |
| `infra/eks/data.tf` | Reads the base stack's outputs (network, security groups, secret ARNs) from its state. |
| `deploy/k8s/certforge/` | The Helm chart: three Deployments, Services, Ingress, HPAs, PDBs, NetworkPolicies, service accounts, secret mappings, the bootstrap hook, and `values.schema.json`. |
| `deploy/k8s/platform/namespace.yaml` | Namespace with Pod Security labels, quota, limit ranges, default-deny and DNS policies, and the deployer Role/RoleBinding. |
| `deploy/k8s/platform/install.sh` | Installs metrics-server, the CSI driver and AWS provider, and the load balancer controller, at pinned chart versions it first checks exist. |
| `deploy/k8s/test/` | `validate.sh` (lint, render, schema validation, policy checks, refusals) and `check-manifests.py` (the policy rules, with a self-test). |
| `.github/workflows/deploy-eks.yml` | `helm upgrade --install --atomic`, wait for the load balancer, smoke test. |
| `tools/tf-static-check.py` | Offline Terraform reference checks (run in CI). |
| `infra/modules/github-oidc` | **Changed:** a `deploy_eks` role that can only describe the cluster. |
| `infra/envs/dev` | **Changed:** `enable_ec2_runtime` switch; the model-key secret now has a placeholder value (the CSI driver refuses a secret with none). |

## 4. Runbook, in order

Tools on your laptop: `aws`, `terraform` (1.10+), `kubectl`, `helm`. Same region everywhere.

1. **Re-apply `infra/bootstrap`**: adds the `deploy_eks` role. Add GitHub variable `AWS_ROLE_ARN_DEPLOY_EKS`.
2. **Base stack** (`infra/envs/dev`): set `enable_ec2_runtime = false` in `dev.tfvars` if you are not running EC2, then apply. For EKS high availability also set `nat_per_az = true` (about $33 a month more).
3. **Cluster:** `cd infra/eks`, copy `backend.hcl.example` and `terraform.tfvars.example`, fill in the bucket and region, then `terraform init -backend-config=backend.hcl && terraform apply`. (About 15 minutes.)
4. **Add-ons:** `eval "$(terraform output -raw platform_install_env)"` then `make eks-platform` from the repo root.
5. **Model key:** `aws secretsmanager put-secret-value --secret-id certforge/dev/llm --secret-string '{"GROQ_API_KEY":"gsk_..."}'`
6. **GitHub variable** `EKS_CLUSTER_NAME` (from `terraform output github_variable`). This switches EKS deploys on.
7. **Push to `main`.** CI -> build -> `deploy-eks`.

## 5. Things to try (this is where the Kubernetes learning is)

* Apply a pod that runs as root in the `certforge` namespace: Pod Security rejects it.
* `kubectl auth can-i create namespace --as-group certforge-deployers --as x`: no. `... create deployments -n certforge`: yes.
* `kubectl -n certforge exec deploy/api -- node -e "fetch('https://example.com')"`: blocked by network policy; the tutor can reach 443 and the api cannot.
* `kubectl drain` a node and watch the PDBs keep one pod of each service up.
* Generate load and watch `kubectl get hpa -w` add api pods (needs metrics-server).
* Kill the api pods and watch `/readyz` and the ALB target health during the rollout.
* Change a deliberate mistake into the chart and watch `make k8s-test` refuse it.

## 6. Verified, and not

**Ran and passed (no cluster needed)**
* The chart: `helm lint --strict`, renders 25 objects, **all 25 validate against the Kubernetes 1.35 schemas** (including the Secrets Store CRD), across 4 value combinations.
* **Policy checks:** 8 groups of security and reliability rules pass on the rendered chart, and a self-test shows **16 of 16** deliberately broken manifests are caught.
* **Refusals:** the `latest` tag, a missing registry, a malformed account id, an unknown provider, a custom provider with no URL, and bootstrap with no admin secret are all rejected.
* Terraform: `fmt` clean, the offline reference checker clean (and it catches injected mistakes), workflows `actionlint` clean, scripts `shellcheck` clean.

**Not verified: I cannot run a cluster or AWS from here**
* **Everything that happens on a real cluster.** The first `terraform apply` of `infra/eks` and the first deploy are the real test.
* Whether **EKS 1.35** is available in your region today (`aws eks describe-cluster-versions`); the Kubernetes version and add-on versions resolve at apply time.
* The Secrets Store CSI mapping, in particular how the AWS provider treats an **empty** `GROQ_API_KEY` value, and the pinned add-on chart versions (the script checks they exist).
* That the unprivileged nginx image runs correctly with a **read-only root filesystem** and the two scratch volumes.
* That the VPC CNI network policy engine admits the load balancer's traffic through the `ipBlock` rule (the CIDRs assume the default VPC range).
* The access-entry to RBAC group mapping, and Helm 3.17 (CI) behaving like the Helm 4 I tested with.
* The IAM roles' sufficiency (the load balancer controller policy is the upstream one; the rest are mine).

## 7. Cost (rough estimate; check current pricing)

About **$210-230 a month while running**: EKS control plane about $73, two `t3.medium` nodes about $60, the ALB about $18, one NAT about $33 (double with `nat_per_az`), RDS Multi-AZ about $30. Setting `enable_ec2_runtime = false` removes the EC2 runtime's roughly $50. **Destroy when idle**: `terraform destroy` in `infra/eks` first, then the base stack.

## 8. Known gaps

* **Not included:** elastic node scaling (Karpenter), admission policies beyond Pod Security (Kyverno), metrics dashboards (Prometheus and Grafana) and log shipping (Fluent Bit). The node group is a fixed size.
* The cluster API endpoint is open to the internet by default (authenticated); restrict `api_allowed_cidrs` to your IP if you only deploy from a laptop. Pipeline deploys from GitHub-hosted runners need it open.
* HTTP only until you set `ingress.certificateArn`.
* The cluster's IAM (`infra/eks`) is applied by hand, so unlike the rest it has no approval workflow; that is the point of the split.
