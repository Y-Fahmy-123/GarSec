# Duebird's Keycloak

Keycloak 26.8.4 with three sign-in steps of our own. Everything else is configuration, in [`deploy/duebird-data/files/`](../../../deploy/duebird-data/files/).

| Step | Used in | Why Keycloak's own isn't enough |
|---|---|---|
| `duebird-magic-link` | The `duebird-magic-link` flow, behind "Email me a sign-in link" | Keycloak's link signs in as soon as the page loads, so a mail scanner uses it up. Ours shows the account and waits for a click, sends at most 5 an hour, and answers the same for unknown emails |
| `duebird-verified-email` | The first sign-in through Google or GitHub | Keycloak links GitHub's primary address without checking that GitHub verified it. That would let anyone take over an account |
| `duebird-mfa-condition` | After a password, a link or a social sign-in | Keycloak asks for a code either when one is set up or when the app asks, not both, and the API needs the level in the token |

The first two also remove any password from an account whose email nobody had proved yet: a stranger may have set it.

`docker build` compiles the code against the libraries in the Keycloak image. The tests are in [`../api/test/e2e/keycloak.e2e.js`](../api/test/e2e/keycloak.e2e.js) (`make e2e`). **Run them on every Keycloak upgrade:** these interfaces are internal to Keycloak and may change.

The Keycloak image has no package manager, so its security fixes come only with a newer digest in the [`Dockerfile`](Dockerfile). The image scan in CI warns when one is due. A newer Keycloak also upgrades its database when it starts, and an older one can't use it after that: back up the database first.
