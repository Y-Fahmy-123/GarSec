// Duebird API — foundation service.
// This is the hello-world that proves the pipeline (commit -> build -> deploy
// to staging). Real features (auth, orgs, invoices) arrive in the S1+ sprints.
import express from "express";

const app = express();
app.disable("x-powered-by");

const VERSION = process.env.DUEBIRD_VERSION || "dev";
const ENV = process.env.DUEBIRD_ENV || "local";

// Liveness/readiness for Kubernetes.
app.get("/healthz", (_req, res) => res.json({ status: "ok" }));

// Proves which build is actually running in a namespace.
app.get("/", (_req, res) =>
  res.json({ service: "duebird-api", version: VERSION, environment: ENV }));

// Exported for tests; only listen when run directly.
export { app };

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080);
  app.listen(port, () => console.log(`duebird-api listening on ${port} (${ENV}, ${VERSION})`));
}
