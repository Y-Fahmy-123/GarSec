// Authorization middleware. Every non-anonymous route is mounted behind it, and
// handlers take the organization only from `req.caller`, never from the request.
import { unauthorized, unavailable } from "../errors.js";
import { InvalidTokenError } from "./tokens.js";

const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/i;

export function createAuthenticate({ verifyToken, database, log }) {
  return async function authenticate(req, _res, next) {
    try {
      const token = BEARER.exec(req.get("authorization") ?? "")?.[1];
      if (!token) throw new InvalidTokenError("missing_or_malformed");
      const subject = await verifyToken(token);
      const caller = await database.resolveCaller(subject);
      if (!caller) throw new InvalidTokenError("no_organization");
      req.caller = caller;
      return next();
    } catch (error) {
      if (error instanceof InvalidTokenError) {
        log("auth.request_refused", { requestId: req.id, reason: error.code });
        return next(unauthorized());
      }
      // Keycloak or the database can't be reached: deny (CLAUDE.md rule 6).
      return next(unavailable(error));
    }
  };
}
