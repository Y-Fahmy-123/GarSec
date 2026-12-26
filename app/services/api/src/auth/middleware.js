// The authorization middleware. A route inside an organization is mounted as
//
//   identify, limit("standard"), authenticate, authorize("<operationId>")
//
// and its handler takes the organization only from `req.membership`, never from
// the request itself. The rules are in policy.js. ADR-003 plans to move them to
// OPA; `authorize` is the only place that would change.
import { mfaRequired, notFound, unauthorized, unavailable } from "../errors.js";
import { decide as decideFromTable, grantNeedsFreshMfa, hasFreshMfa } from "./policy.js";
import { InvalidTokenError } from "./tokens.js";

const POLICY_TIMEOUT_MS = 250; // ADR-003
const DECISIONS = new Set(["allow", "not_found", "mfa_required"]);
const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/i;

export function createAuth({ verifyToken, resolveCaller, log, decide = decideFromTable }) {
  // Puts one question to the policy. An error, no answer in time or an answer
  // that isn't one of the three throws, and the request is refused (SC-X.2).
  async function ask(question) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("the policy didn't answer in time")), POLICY_TIMEOUT_MS);
    });
    try {
      const decision = await Promise.race([decide(question), timeout]);
      if (!DECISIONS.has(decision)) throw new Error("the policy gave an unreadable answer");
      return decision;
    } finally {
      clearTimeout(timer);
    }
  }

  function refuse(req, next, error) {
    if (error instanceof InvalidTokenError) {
      log("auth.request_refused", { requestId: req.id, reason: error.code });
      return next(unauthorized());
    }
    // Keycloak, the database or the policy can't answer: deny (CLAUDE.md rule 6).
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
      return async function enforcePolicy(req, _res, next) {
        const membership = req.caller.memberships.find((entry) => entry.organizationPublicId === req.params.orgId);
        let decision = "not_found";
        try {
          if (membership) decision = await ask({ operation, role: membership.role, session: req.session });
        } catch (error) {
          return refuse(req, next, error);
        }
        if (decision === "allow") {
          req.membership = membership;
          // For an operation that carries out others, such as bulkInvoices.
          req.allows = async (other) =>
            await ask({ operation: other, role: membership.role, session: req.session }).catch((error) => { throw unavailable(error); }) === "allow";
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
