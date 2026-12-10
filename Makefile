.DEFAULT_GOAL := help
SHELL := /bin/bash

help: ## Show this help
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

secrets: ## Generate .env with fresh secrets (refuses to overwrite)
	@test ! -f .env || { echo ".env already exists — delete it first"; exit 1; }
	@sed -e "s|^JWT_SECRET=.*|JWT_SECRET=$$(openssl rand -hex 32)|" \
	     -e "s|^INTERNAL_KEY=.*|INTERNAL_KEY=$$(openssl rand -hex 24)|" \
	     -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$$(openssl rand -hex 16)|" \
	     -e "s|^APP_DB_PASSWORD=.*|APP_DB_PASSWORD=$$(openssl rand -hex 16)|" \
	     .env.example > .env
	@echo ".env written with fresh secrets"

up: ## Start the stack (tutor uses Groq by default; set GROQ_API_KEY in .env)
	docker compose up -d --build

down: ## Stop everything, keep data
	docker compose down

nuke: ## Stop everything and delete the database volume
	docker compose down -v

logs: ## Tail all logs
	docker compose logs -f --tail=80

ps: ## Show service health
	docker compose ps

content: ## Regenerate services/api/src/content/data.json from the content banks
	node services/api/content-src/generate-content.cjs

bootstrap: ## (Re)create the app's database login and schema; also applies a rotated APP_DB_PASSWORD
	docker compose run --rm db-bootstrap

test: ## Run the unit tests that need no containers
	node --test "services/*/test/*.test.js" "web/test/*.test.js" && node tools/contract-test.js && node tools/check-runtime-sync.js

test-db: ## Integration tests against a real PostgreSQL (needs TEST_PG_HOST, TEST_PG_DB, TEST_PG_ADMIN_USER, TEST_PG_ADMIN_PASSWORD)
	node --test "services/api/test/integration/*.test.js"

health: ## Check every service
	@for s in web api tutor; do \
	  printf "%-10s " $$s; \
	  docker compose exec -T $$s sh -c 'curl -fsS http://localhost:$${PORT:-8000}/healthz || wget -qO- http://localhost:8000/healthz' 2>/dev/null || echo "unreachable"; \
	done

psql: ## Open a psql shell
	docker compose exec postgres psql -U $${POSTGRES_USER:-certforge} -d $${POSTGRES_DB:-certforge}

.PHONY: help bootstrap content secrets up down nuke logs ps test test-db health psql

smoke: ## End-to-end API journey against a running stack (BASE_URL=http://localhost:8000)
	node tools/smoke.js $${BASE_URL:-http://localhost:8000}

install: ## Install dependencies for every package (needed once for `make test`)
	@for d in services/api services/tutor; do (cd $$d && npm ci --no-audit --no-fund); done

.PHONY: smoke install

k8s-test: ## Validate the Helm chart without a cluster (needs helm, kubeconform, python3 + PyYAML)
	bash deploy/k8s/test/validate.sh

tf-check: ## Offline Terraform reference checks over all of infra/ (no registry or AWS needed)
	python3 tools/tf-static-check.py infra

eks-platform: ## Install the cluster add-ons (run once; eval "$(terraform -chdir=infra/eks output -raw platform_install_env)" first)
	bash deploy/k8s/platform/install.sh

.PHONY: k8s-test tf-check eks-platform
