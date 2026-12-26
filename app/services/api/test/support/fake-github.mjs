// The parts of GitHub's API that Keycloak calls, for the end-to-end tests. The
// "code" and the token are the signed-in person, base64url-encoded: { id, login, emails }.
import { createServer } from "node:http";

createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const send = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (req.url === "/login/oauth/access_token") {
    return send({ access_token: new URLSearchParams(body).get("code"), token_type: "bearer", scope: "user:email" });
  }
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  const person = token && JSON.parse(Buffer.from(token, "base64url"));
  if (person && req.url === "/user") return send({ id: person.id, login: person.login, name: person.login, email: null });
  if (person && req.url === "/user/emails") return send(person.emails);
  return res.writeHead(req.url === "/healthz" ? 200 : 404).end();
}).listen(8080);
