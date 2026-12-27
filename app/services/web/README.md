# Web

The edge, and the few pages Duebird has so far. One Caddy with static files: no code of its own and no secrets.

| Host | Everyone's door | Staff network's door |
|---|---|---|
| `app.` | The web app's shell (`site/app`) | The same, and `/staff` (`site/staff`) |
| `pay.` | The payer's page, the report page (`site/pay`), and the two parts of the API that they call | |
| `api.` | `/v1/*` | `/v1/*` and `/internal/*` |
| `auth.` | Keycloak's sign-in for customers | All of Keycloak: the console, the staff realm |
| `files.`, `checkout.` | The files gateway, and the mock payment provider's page | |

**Everything that isn't listed in the [`Caddyfile`](Caddyfile) is a 404.** So a new route of the API or Keycloak stays inside until someone adds it here.

**The two doors are two ports,** not a check of the client's address, which would depend on every proxy in between. The staff door is the second layer for `/internal`. The first is the API's own check (SC-ADM-1.1).

## Rules for a page

1. Scripts and styles are files. The security policy blocks anything inline.
2. Text from the API goes into `textContent`. A test refuses `innerHTML` and its relatives: customers choose the names that staff see (T-STF-16).
3. No token in script, storage or an address, except after the `#` of a link that was sent by email.

## Try it

`docker compose up -d --build --wait` in `app/`, then <http://localhost:5173>. Payers' links go to `pay.localhost:5173`.

The staff page needs the staff door under the app's own address, as split DNS does it in a real network. Start a browser for it:

```bash
chrome --user-data-dir=/tmp/staff --host-resolver-rules="MAP localhost:5173 127.0.0.1:5174"
```

There's no staff account yet. Make one as [`deploy/README.md`](../../../deploy/README.md#staff) says.

## Test

`make test SERVICE=web` from `app/`. It needs Docker only.
