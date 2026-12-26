// The authorization middleware. A route inside an organization is mounted as
//
//   identify, limit("standard"), authenticate, authorize("<operationId>")
//
// and its handler takes the organization only from `req.membership`, never from
// the request itself. The rules are in policy.js. ADR-003 plans to move them to
// OPA; `authorize` is the only place that would change.
import { mfaRequired, notFound, unauthorized, unavailable } from "../errors.js";
import { decide, grantNeedsFreshMfa, hasFreshMfa } from "./policy.js";
import { InvalidTokenError } from "./tokens.js";

const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/i;

export function createAuth({ verifyToken, resolveCaller, log }) {
  function refuse(req, next, error) {
    if (error instanceof InvalidTokenError) {
      log("auth.request_refused", { requestId: req.id, reason: error.code });
      return next(unauthorized());
    }
    // Keycloak or the database can't be reached: deny (CLAUDE.md rule 6).
    return next(unavailable(error));
  }

  return {
    // Reads the token, so the rate limit can count the person. Refusing a bad
    // one is left to `authenticate`, after the limit has counted the request.
    async identify(req, _res, next) {
      try {
        const token = BEARER.exec(req.get("authorization") ?? "")?.[1];
        if (!token) throw new InvalidTokenError("missing_or_malformed");
        req.session = await verifyToken(token);
      } catch (error) {
        req.sessionError = error;
      }
      return next();
    },

    async authenticate(req, _res, next) {
      if (!req.session) return refuse(req, next, req.sessionError ?? new InvalidTokenError("not_identified"));
      try {
        req.caller = await resolveCaller(req.session);
        return next();
      } catch (error) {
        return refuse(req, next, error);
      }
    },

    // Not a member, not the right role and no such organization all look the
    // same: 404 (SC-X.1).
    authorize(operation) {
      return function enforcePolicy(req, _res, next) {
        const membership = req.caller.memberships.find((entry) => entry.organizationPublicId === req.params.orgId);
        const decision = membership ? decide({ operation, role: membership.role, session: req.session }) : "not_found";
        if (decision === "allow") {
          req.membership = membership;
          return next();
        }
        log("authz.refused", {
          requestId: req.id, operation, reason: decision, userId: req.caller.user?.publicId, organizationId: membership?.organizationPublicId,
        });
        return next(decision === "mfa_required" ? mfaRequired() : notFound());
      };
    },

    // After the body is validated, for routes that hand out a role.
    authorizeGrant(req, _res, next) {
      if (grantNeedsFreshMfa(req.body.role) && !hasFreshMfa(req.session)) {
        log("authz.refused", { requestId: req.id, operation: "grant_owner", reason: "mfa_required", userId: req.caller.user.publicId });
        return next(mfaRequired());
      }
      return next();
    },
  };
}
