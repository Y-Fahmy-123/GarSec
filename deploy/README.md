# deploy

The Helm charts that put a copy of Duebird into a namespace. Built to [platform design 1.0](../docs/03-platform/platform-design.md) and the [architecture](../docs/02-design/architecture.md).

| Chart | Holds | Release |
|---|---|---|
| [`duebird-data`](duebird-data/) | PostgreSQL, Redis (sessions, jobs), Keycloak, Mailpit, the file store and its gateway, the mock payment, tax and SMS providers | `duebird-data`, installed first |
| [`duebird`](duebird/) | Database migrations, and the file store's setup, then the API, the edge with the pages, the two workers, the scheduler and the renderer | `duebird-api` |

**Why two charts?** Migrations run as a Helm `pre-install` job, and Helm runs those before it creates anything else in the same chart. With PostgreSQL in that chart, the first install would wait for a database that doesn't exist yet. It also means that rolling back the API never touches the database.

## Put it into a namespace

```bash
# Once per namespace: the secrets (see infra/secrets/README.md)
helm upgrade --install duebird-data deploy/duebird-data \
  -f deploy/duebird-data/values-staging.yaml \
  --set keycloak.image=git.duebird.local/duebird/keycloak@sha256:<the digest the pipeline built> \
  --set paymentProvider.image=git.duebird.local/duebird/payment-provider@sha256:<the digest the pipeline built> \
  --set taxProvider.image=git.duebird.local/duebird/tax-provider@sha256:<the digest the pipeline built> \
  --set smsProvider.image=git.duebird.local/duebird/sms-provider@sha256:<the digest the pipeline built> --wait --timeout 10m
helm upgrade --install duebird-api deploy/duebird \
  -f deploy/duebird/values-staging.yaml \
  --set image.repository=git.duebird.local/duebird/api \
  --set image.digest=sha256:<the digest the pipeline built> \
  --set worker.image.repository=git.duebird.local/duebird/worker \
  --set worker.image.digest=sha256:<the digest the pipeline built> \
  --set renderer.image.repository=git.duebird.local/duebird/renderer \
  --set renderer.image.digest=sha256:<the digest the pipeline built> \
  --set web.image.repository=git.duebird.local/duebird/web \
  --set web.image.digest=sha256:<the digest the pipeline built> --wait --timeout 3m
```

The pipeline runs the same two commands as the namespace's `deployer` account, with `HELM_DRIVER=configmap`: that account may not read secrets, which is where Helm keeps its release records by default. Use the same setting when you run them by hand, or Helm won't see the pipeline's releases.

## Deploy by digest, never a tag

The chart **refuses to render without a `sha256:` image digest**. This is the T-CICD-13 fix: a tag like `staging` or `release` can be moved, and whoever moves it changes what production runs; a digest can't be moved. The pipeline (step 5) fills in the digest it built and tested.

```bash
helm template duebird deploy/duebird -f deploy/duebird/values-staging.yaml \
  --set image.repository=git.duebird.local/duebird/app \
  --set image.digest=sha256:<the digest the pipeline built>
```

Passing a tag, or no digest, fails on purpose:

```
image.digest must be a sha256:... digest, not a tag (T-CICD-13)
```

## Also baked in

- Pods run **non-root**, read-only root filesystem, all capabilities dropped, `RuntimeDefault` seccomp.
- `environment` must be `staging` or `prod` — a typo can't invent a namespace.
- Per-environment values in `values-staging.yaml` / `values-prod.yaml`.

## Try it on this machine

Without the forge there's no `git.duebird.local` to pull from. [`infra/kind/registry.sh`](../infra/kind/registry.sh) starts a registry that the kind cluster can use instead. After `infra/setup`, from the repository's root, in Git Bash on Windows:

```bash
infra/kind/registry.sh
publish() {  # publish <service> <folder>
  docker build -q -t "localhost:5001/duebird/$1:local" "$2" && docker push -q "localhost:5001/duebird/$1:local"
  docker inspect --format='{{index .RepoDigests 0}}' "localhost:5001/duebird/$1:local"
}
for service in api keycloak worker renderer web; do publish $service app/services/$service; done
for vendor in payment-provider tax-provider sms-provider; do publish $vendor app/thirdparty/$vendor; done
```

It prints each image's digest. Create the secrets, then run the two `helm` commands from the top of this page with those digests, and `localhost:5001` for `git.duebird.local`. `infra/kind/registry.sh delete` and `kind delete cluster --name duebird` take it all away.

## PostgreSQL

| Role | Can | Used by |
|---|---|---|
| `duebird_migrator` | Owns the schema and tables | The migration job only |
| `duebird_api` | Use the tables. Not an owner, not a superuser, no `BYPASSRLS`, so row-level security applies | The API |
| `duebird_payments` | Record provider events and payments, and mark invoices paid | The API's payment event handler |
| `duebird_worker` | Send invoices and reminders and deliver webhooks, one organization at a time | `worker-general` |
| `duebird_reader` | Read what a report or export can hold, and nothing else. It can't log in: `duebird_worker` takes it on for those queries | `worker-general` |
| `duebird_recon` | Read every organization's payments and refunds, settle refunds, and write reconciliation results | `worker-money` |
| `keycloak` | Its own `keycloak` database and nothing in `duebird` (T-IDN-23) | Keycloak |

The scripts in [`duebird-data/files/`](duebird-data/files/) create them **once, on an empty volume**. Changing a script or a password in the secret doesn't change a database that already exists. The volume survives scaling to zero and `helm uninstall`.

**Upgrading an environment from before sprint 3** needs the three new roles, or migration 005 fails and the release stops. Create the new secrets, upgrade `duebird-data`, run this once, then upgrade `duebird`:

```bash
kubectl exec -n duebird-staging postgres-0 -- \
  psql -v ON_ERROR_STOP=1 -U postgres -d duebird -f /docker-entrypoint-initdb.d/11-duebird-service-roles.sql
```

**Upgrading an environment from before sprint 7** needs one more role, or migration 009 fails and the release stops. Upgrade `duebird-data`, run this once, then upgrade `duebird`:

```bash
kubectl exec -n duebird-staging postgres-0 -- \
  psql -v ON_ERROR_STOP=1 -U postgres -d duebird -f /docker-entrypoint-initdb.d/12-duebird-reader-role.sql
```

It also needs a new `signing-key`: the old one was random text that nothing used, and the API doesn't start with it. Run `make-secrets.sh` again with the same values as before and without `SIGNING_KEY`, and it makes an RSA key.

## Keycloak

The image is our own, from [`app/services/keycloak`](../app/services/keycloak/). There are three realms in [`duebird-data/files/`](duebird-data/files/), also used by `app/compose.yaml`: `duebird` for people who sign in directly (password, emailed link, Google, GitHub), and `duebird-sso` for people whose organization's own provider vouches for them, and `duebird-staff` for staff (below). In `duebird-sso` nobody has a password and no accounts are linked ([spike 4](../docs/02-design/spike-results/spike-4.md)).

The `duebird` realm locks an account for a while after 5 failed sign-ins (the login rate limit) and requires passwords of at least 12 characters.

| Client | Kind | For |
|---|---|---|
| `duebird-spa` (both realms) | Public, authorization code with PKCE | The web app. Redirects only to the environment's `app.` address |
| `duebird-web` (both customer realms) | Confidential, authorization code with PKCE | The API, signing members in with a browser. Comes back to `api.` only |
| `duebird-admin` (`duebird-staff`) | The same | The API, signing staff in |
| `duebird-api` | Every sign-in method off, no secret set | The audience of access tokens (`aud=duebird-api`). It can't get tokens itself |
| `duebird-provisioner` (both realms) | Confidential, service account. `manage-users`, plus `manage-identity-providers` in `duebird-sso` | Accounts at signup and invite, ending sessions, and organizations' providers |

- **Each realm is imported once.** After that, change it in Keycloak too: Keycloak skips a realm that already exists. **So upgrading an environment from before sprint 1 adds `duebird-sso` but leaves `duebird` as it was,** without magic links, social sign-in or the MFA level that single sign-on settings need. Until launch, the simplest way is to delete the namespace's PostgreSQL volume and install again.
- **Upgrading an environment from Keycloak 26.0 to 26.8 needs one step by hand.** Keycloak's admin API now accepts only tokens with the scope `kc-admin-api`. New realms give it to `duebird-provisioner`; existing ones don't, and until they do, signups, invites and changes to single sign-on fail with a 503. Back up the `keycloak` database first: 26.8 upgrades it, and 26.0 can't use it after that. Then deploy, and run:

```bash
kubectl exec -i -n duebird-staging deploy/keycloak -c keycloak -- bash -s <<'EOF'
set -e
kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
kc config credentials --server http://localhost:8080 --realm master --user admin --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"
for realm in duebird duebird-sso; do
  client=$(kc get clients -r $realm -q clientId=duebird-provisioner --fields id --format csv --noquotes)
  scope=$(kc get client-scopes -r $realm --fields id,name --format csv --noquotes | grep ,kc-admin-api$ | cut -d, -f1)
  kc update clients/$client/default-client-scopes/$scope -r $realm -n -b '{}'
done
rm /tmp/kcadm.config
EOF
```

- **`keycloak.issuer` and `keycloak.publicUrl` must agree** (they're in different charts). If they don't, the API refuses every token.
- **Social sign-in is off by default.** Add the provider's client ID and secret with `make-secrets.sh`, and set `keycloak.googleLogin` or `keycloak.githubLogin`, before the first install. The address to register there is `https://auth.<...>/realms/duebird/broker/google/endpoint` (or `github`).
- **The console isn't on the public `auth.` address,** and neither are the `master` realm, the account pages and the staff realm (SC-ADM-1.3). Use the staff door.

Mail lands in the namespace's own Mailpit. To read it: `kubectl port-forward -n duebird-staging svc/mailpit 8025`.

## The edge

`edge` ([`app/services/web`](../app/services/web/)) is the only way in from outside. It has two Services:

| Service | For | Reached from |
|---|---|---|
| `edge` | Everyone: `app.`, `pay.`, `api.`, `auth.`, `files.` and `checkout.` | Anywhere, on port 8443 of the pod |
| `edge-staff` | Staff: `/internal`, the staff page and all of Keycloak | The staff network. `infra/policies` lets nobody else in |

**Never put `edge-staff` behind a public address.** On one machine, both are reached by `kubectl port-forward`, with the names in the hosts file:

```bash
kubectl port-forward -n duebird-staging svc/edge 443:443         # everyone's
kubectl port-forward -n duebird-staging svc/edge-staff 443:443   # staff's, instead of the other
```

- **Its certificates are its own,** so a browser warns, and new ones are made after a restart. A public deployment needs real ones: take `local_certs` out of the Caddyfile and give `/data` a volume.
- **`trustedProxies` is kind's whole pod network,** because the edge has no fixed address. With Calico it's `192.168.0.0/16`.
- **It writes no access log,** so no pay token lands in one (SC-X.16). Before turning one on, mask them.

**Upgrading an environment from before sprint 8** needs two new secrets, `KEYCLOAK_WEB_CLIENT_SECRET` and `KEYCLOAK_STAFF_CLIENT_SECRET`. Run `make-secrets.sh` with them and `kubectl apply -f infra/policies/` before the two charts. Keycloak then adds the realm `duebird-staff` by itself, but **not the client `duebird-web` to the two realms that exist**. Copy it there from the realm files, or sign-in with a browser fails.

## Staff

Nobody is staff until an administrator says so. In Keycloak's console, through the staff door:

1. In the realm `duebird-staff`, add a user with a name and an email address in `staffEmailDomain`.
2. Under Credentials, choose "Credential Reset", the action "Webauthn Register Passwordless", and send the email. The link in it leads to setting up a passkey, and works once.

There's no other way in, also after a lost key: delete the old credential and send a new email. When someone leaves, disable the account **and** sign out their sessions. The API's own session can go on for up to 30 minutes without use, or 8 hours in total. Until that's automatic (P7), restarting `redis-sessions` ends it, along with everyone else's.

## Redis

`redis-sessions` holds the rate-limit counters and the sessions of people who signed in with a browser (ADR-004). The API's user, `duebird_api`, can touch only those, and the default user is off. They're in memory only, so a restart resets the counters and signs everyone out. While it's down or full, limited routes answer 503.

**`trustedProxies` in the `duebird` chart names the edge.** Without it every visitor would share one limit on signup and links. Signed-in people are counted one by one either way. The API refuses to start with a range that trusts everyone.

`redis-jobs` holds the job queues. Each service has its own user, limited to its own queue ([`redis-jobs.sh`](duebird-data/files/redis-jobs.sh)). It's in memory only: jobs name rows in PostgreSQL, so a sweep finds what a restart loses.

## Payments

**The provider is a mock in both environments,** like Mailpit is for mail: whoever opens its page can "pay". Before anyone relies on a payment, set `paymentProvider.enabled=false` in `duebird-data`, and `payments.providerUrl`, `payments.checkoutUrl` and `payments.isMock=false` in `duebird`. From then on, anything but public HTTPS is refused.

Alerts are log lines with `"alert": true`: refused and held payment events, differences found by reconciliation, reconciliation that hasn't finished for 26 hours, uncertain sends and abuse reports. **Nothing forwards them to a person yet** (P7).


## Webhooks and reminders

**Upgrading an environment from before sprint 6** needs two new secrets, `SMS_PROVIDER_KEY` and `WEBHOOK_SIGNING_KEY`. Run `make-secrets.sh` with them and `kubectl apply -f infra/policies/` before the two charts. Without the policies, the mock SMS provider gets the network of every other pod.

- **`webhook-signing-key` must never change.** Every endpoint's signing secret is made from it, so with a new one all customers' systems refuse Duebird's deliveries until they register again. Keep a copy.
- **Webhooks go to public HTTPS addresses only,** in every environment. So an endpoint in the cluster or on your machine can't receive one. That's on purpose (ADR-009): there is no setting for it.
- **An endpoint is paused after 20 failures in a row,** with an alert. Its owner sees `paused` in the list, and starts again by deleting it and registering a new one.
- **The SMS provider is a mock:** no phone gets a message. Before a real one: set `smsProvider.enabled=false` in `duebird-data`, and `smsProvider.url` and `smsProvider.isMock=false` in `duebird`. The provider has to honour `Idempotency-Key`, and tell whether it got a message.
- The schedule for reminders runs from 08:00 to 17:00 UTC.

## Files and PDFs

- **The file store holds logos, invoice PDFs, receipts, reports and exports,** encrypted with `files-master-key`. Keep a copy of that key apart from the backups: without it the files can't be read.
- **Exports are deleted after 7 days and reports after 90,** by the store's own clean-up rules. The setup job sets them on every deploy.
- **Only `files-gateway` faces outward,** as `files.` once Caddy is deployed. The store has its management functions on the same port, so never publish it directly.
- **The file store holds logos, invoice PDFs and receipts,** encrypted with `files-master-key`. Keep a copy of that key apart from the backups: without it the files can't be read.
- **Only `files-gateway` faces outward,** as `files.`, through the edge. The store has its management functions on the same port, so never publish it directly.
- **The renderer needs its seccomp profile on the node,** or its pod doesn't start. `infra/setup.sh` puts it there. For a cluster that already exists:

```bash
docker exec duebird-control-plane mkdir -p /var/lib/kubelet/seccomp/duebird
docker cp app/services/renderer/seccomp/renderer.json duebird-control-plane:/var/lib/kubelet/seccomp/duebird/
kubectl apply -f infra/policies/
```

**Apply the policies too.** Until then the namespace's general rules give the renderer the network of every other pod.

The tax provider is a mock, one flat rate for everyone. Before a real one: collect addresses, then set `taxProvider.enabled=false` in `duebird-data`, and `taxProvider.url` and `taxProvider.isMock=false` in `duebird`.

## Memory and idle staging

Limits add up to about 4.3 GB for staging and 4.6 GB for production, which has two API pods. Staging is stopped when nobody is using it, **by hand**:

```bash
deploy/staging.sh sleep   # stops every pod, keeps the data
deploy/staging.sh wake    # or just deploy: that wakes it too
```

## Verified (2026-12-26)

In a throwaway kind cluster, with both environments running side by side, installed as each namespace's `deployer` account:

| Claim | Result |
|---|---|
| `helm lint` and `helm template` pass for both charts, staging and prod | Confirmed |
| Refuses a missing digest, a tag instead of a digest (API or datastore image), and an unknown environment | Confirmed |
| Migrations finish before the first API pod is created. A failed migration stops the release and the running API is untouched | Confirmed |
| `duebird_api` isn't an owner or superuser, can't bypass row-level security or create tables, and gets an error with no organization set | Confirmed |
| No Duebird role can open Keycloak's database, and Keycloak can't open Duebird's | Confirmed |
| The whole end-to-end suite (`app/services/api/test/e2e`) in staging and in production: signup, sign-in by password, link, social and SSO, invites, limits | Confirmed |
| The role matrix over HTTP: 9 operations as 8 kinds of session, including an MFA check that was really 11 minutes old | Confirmed |
| Upgrading from the release before memberships: an owner keeps their organization, role and session. An account that a stranger had signed up goes to the email's owner, without the stranger's password | Confirmed |
| An email domain verified through real DNS; refused without the record and with a wrong one | Confirmed |
| Keycloak and the API reach public HTTPS addresses and nothing else outside the namespace; Redis reaches none | Confirmed, except the node's own Kubernetes API, which kindnet doesn't block for any pod |
| `duebird-spa` is refused with a foreign redirect, without PKCE, and with a password grant. `duebird-api` can't get a token | Confirmed |
| The 11th signup request in a minute gets 429, whatever `X-Forwarded-For` says, and both production API pods share the count | Confirmed |
| With Redis stopped, limited routes answer 503. They recover by themselves when it's back | Confirmed |
| Redis refuses `duebird_api` any other key or command, and refuses the default user | Confirmed |
| In `duebird`, `duebird-provisioner` has `manage-users` only: it can create users, but can't read clients or the realm's event settings | Confirmed |
| Staging sleeps, wakes, and is woken by a deploy, with its data kept | Confirmed |
| Memory with no load | Keycloak 430–490 MB, PostgreSQL 55 MB, API 30 MB, Mailpit 8 MB |

Sprint 4, in a throwaway kind cluster (2026-12-27):

| Claim | Result |
|---|---|
| The renderer starts with its profile, makes a PDF, and draws pages in separate user, network and process namespaces | Confirmed |
| `mount`, `bpf` and `init_module` are refused there | Confirmed |
| The renderer reaches no pod, no name server, no internet and no metadata address | Confirmed |
| `worker-general` reaches the renderer and the API doesn't. For a few seconds after a worker pod starts, it's refused too, and the job is tried again | Confirmed |
| The file store and its setup job run as the chart has them | Confirmed |

Both charts as a whole, staging only, in a kind cluster on a 16 GB Windows laptop with 8 GB for Docker (2026-12-28):

| Claim | Result |
|---|---|
| The policy check passes with kindnet: the same namespace connects, the other one is blocked | Confirmed |
| The deploy step of `ci.yaml`, as it is there and as the `deployer` account, installs both charts by digest | Confirmed. All 16 pods became ready with no restart, in 4 minutes including the pulls |
| Without a digest, or with a tag, for the web image or Keycloak, the charts refuse to render | Confirmed |
| `npm run test:smoke` through the edge, over HTTPS: from sign-up to payment, PDF, refund, credit note, attachment, report and export | Confirmed |
| `staging.sh sleep` and `wake`, and a second deploy over the first | Confirmed |
| Memory of the whole cluster | 2.4 GB |

**Not tested:** production since sprint 3, and the upgrade steps. Also sign-in with the real Google and GitHub (stand-ins were used), the Gitea pipeline itself, and anything through a public address.
