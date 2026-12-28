# Duebird build targets. CI calls these, so developers run exactly what CI runs.
# Security note (T-CICD-08): privileged CI jobs run this Makefile from `main`,
# never the version in a pull-request branch, so a PR can't rewrite a target.
SERVICE ?= api
SVC_DIR := services/$(SERVICE)

.PHONY: install lint test e2e build image
ifneq ($(filter $(SERVICE),worker renderer web),)
# These tests bring the services they need, so they need Docker only.
CONTAINER_TESTS := docker compose -f $(SVC_DIR)/test/compose.yaml
install:
	$(CONTAINER_TESTS) build

lint:
	@echo "lint: none for these services yet"

test:
	$(CONTAINER_TESTS) down -v
	$(CONTAINER_TESTS) run --build --rm tests; status=$$?; $(CONTAINER_TESTS) down -v; exit $$status
else
install:
	cd $(SVC_DIR) && npm ci

lint:
	cd $(SVC_DIR) && npm run lint

test:
	cd $(SVC_DIR) && npm test
endif

# The slice against real PostgreSQL, Redis, Keycloak and mail. Needs Docker and app/.env.
# From empty: `--build` replaces Keycloak and the mock provider but not PostgreSQL, and then
# they disagree about earlier accounts and payments.
e2e:
	docker compose --profile test down
	docker compose --profile test up -d --build --wait api fake-github payment-provider worker-general worker-money scheduler tax-provider sms-provider files-gateway web
	cd $(SVC_DIR) && npm run test:e2e

# Build the image. REGISTRY and TAG are set by the pipeline.
image:
	docker build -t $(REGISTRY)/duebird/$(SERVICE):$(TAG) $(SVC_DIR)
