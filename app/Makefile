# Duebird build targets. CI calls these, so developers run exactly what CI runs.
# Security note (T-CICD-08): privileged CI jobs run this Makefile from `main`,
# never the version in a pull-request branch, so a PR can't rewrite a target.
SERVICE ?= api
SVC_DIR := services/$(SERVICE)

.PHONY: install lint test build image
install:
	cd $(SVC_DIR) && npm ci

lint:
	cd $(SVC_DIR) && npm run lint

test:
	cd $(SVC_DIR) && npm test

# Build the image. REGISTRY and TAG are set by the pipeline.
image:
	docker build -t $(REGISTRY)/duebird/$(SERVICE):$(TAG) $(SVC_DIR)
