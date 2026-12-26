# Duebird build targets. CI calls these, so developers run exactly what CI runs.
# Security note (T-CICD-08): privileged CI jobs run this Makefile from `main`,
# never the version in a pull-request branch, so a PR can't rewrite a target.
SERVICE ?= api
SVC_DIR := services/$(SERVICE)

.PHONY: install lint test e2e build image
install:
	cd $(SVC_DIR) && npm ci

lint:
	cd $(SVC_DIR) && npm run lint

test:
	cd $(SVC_DIR) && npm test

# The slice against real PostgreSQL, Redis, Keycloak and mail. Needs Docker and app/.env.
e2e:
	docker compose --profile test up -d --build --wait api fake-github
	cd $(SVC_DIR) && npm run test:e2e

# Build the image. REGISTRY and TAG are set by the pipeline.
image:
	docker build -t $(REGISTRY)/duebird/$(SERVICE):$(TAG) $(SVC_DIR)
