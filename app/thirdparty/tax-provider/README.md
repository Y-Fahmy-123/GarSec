# Mock tax provider

Stands in for the tax provider of the [vendor reviews](../../../docs/01-requirements/vendor-reviews.md). It answers `POST /v1/calculate` with one flat rate, `RATE` (default `14.00` percent), to whoever has `API_KEY`.

`MODE` makes it a bad vendor, to see what Duebird does:

| `MODE` | It answers | Duebird |
|---|---|---|
| `honest` | Rate, jurisdiction code and name | Adds the tax and sends the invoice |
| `html` | HTML as the jurisdiction's name | Prints it as text |
| `extra` | More fields than agreed | Drops them |
| `wrong_type`, `redirect`, `down`, `silent` | A number for the rate, a redirect, an error, nothing | Keeps the invoice a draft |

For a real provider, unset `TAX_PROVIDER_IS_MOCK`: then only public HTTPS addresses are called.
