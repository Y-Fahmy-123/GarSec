# Mock SMS provider

Stands in for the SMS provider of the [vendor reviews](../../../docs/01-requirements/vendor-reviews.md). It takes messages from whoever has `API_KEY`, and **no phone ever gets one.**

| Request | Answer |
|---|---|
| `POST /v1/messages` with `reference`, `to` and `text`, and the reference as `Idempotency-Key` | `id`, `reference` and `status`. The same key gives the same message |
| `GET /v1/messages?reference={reference}` | That message with its text, or an empty list |

The last 1,000 messages are kept in memory. To read one, use `docker compose exec`: the service has no port of its own.

`MODE` makes it a bad vendor, to see what Duebird does:

| `MODE` | It answers | Duebird |
|---|---|---|
| `honest` | The message was sent | Marks it sent |
| `refuse` | 422, as for a number that doesn't exist | Gives up on the message |
| `down`, `redirect`, `wrong_type` | An error, a redirect, an answer that breaks the schema | Asks 10 minutes later whether the message arrived, and sends it again only if it didn't |
| `lost` | Nothing, though it took the message | The same, and finds that it did arrive |

For a real provider, unset `SMS_PROVIDER_IS_MOCK`: then only public HTTPS addresses are called.
