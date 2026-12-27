// Stands in for the API, Keycloak, the file gateway and the payment provider. Says which of
// them was asked and for what, and sends headers that the edge has to correct.
import { createServer } from "node:http";

for (const [port, name] of [[8001, "api"], [8002, "keycloak"], [8003, "files"], [8004, "checkout"]]) {
  createServer((req, res) => {
    res.writeHead(200, {
      server: "secret/1.0", "x-powered-by": "secret", "content-type": "application/json", "content-security-policy": "frame-ancestors 'self'", "referrer-policy": "unsafe-url",
      "strict-transport-security": "max-age=1" });
    res.end(JSON.stringify({ name, url: req.url, forwarded: req.headers["x-forwarded-for"], host: req.headers.host }));
  }).listen(port);
}
