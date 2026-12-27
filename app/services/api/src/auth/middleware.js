// The authorization middleware. A route inside an organization is mounted as
//
//   identify, limit("standard"), authenticate, authorize("<operationId>")
//
// Outside one, `authenticatePerson` takes the place of the last two.
//
// and its handler takes the organization only from `req.membership`, never from
// the request itself. The rules are in policy.js. ADR-003 plans to move them to
// OPA; `authorize` is the only place that would change.
import { mfaRequired, notFound, unauthorized, unavailable } from "../errors.js";
import { decide as decideFromTable, grantNeedsFreshMfa, hasFreshMfa, isApiToken } from "./policy.js";
import { InvalidTokenError } from "./tokens.js";

const POLICY_TIMEOUT_MS = 250; // ADR-003
const DECISIONS = new Set(["allow", "not_found", "mfa_required", "unauthorized"]);
const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/i;

// `sessions` reads the cookies of people with a browser (sessions.js). `recordView` writes
// down what staff do as someone else (staff/backoffice.js).
export function createAuth({ verifyToken, resolveCaller, sessions, recordView, log, decide = decideFromTable, now = Date.now }) {
  const uuidIn = ({ orgId: _orgId, ...ids }) => Object.values(ids).find((id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
  const record = (req, operation, refused = false) => recordView({
    staff: { ...req.session, impersonation: req.session.view }, operation, objectId: uuidIn(req.params), refused, ip: req.ip, requestId: req.id });

  // A token wins over a cookie, and a view that staff opened wins over a session of their
  // own: of the two, it can do less.
  async function sessionOf(req) {
    if (req.get("authorization") !== undefined) {
      const token = BEARER.exec(req.get("authorization"))?.[1];
      if (!token) throw new InvalidTokenError("missing_or_malformed");
      return verifyToken(token);
    }
    const staff = await sessions.read("staff", req);
    const view = staff?.impersonation;
    if (view && view.expiresAt > now()) {
      // Not `mfa`: that check was the staff member's, not this person's.
      return Object.freeze({ subject: staff.subject, name: staff.name, signedInAt: staff.signedInAt, mfa: false, provider: null, view });
    }
    const member = await sessions.read("member", req);
    if (!member) throw new InvalidTokenError("missing_or_malformed");
    sessions.assertOwnOrigin(req);
    const { subject, email, signedInAt, mfa, provider } = member;
    return Object.freeze({ subject, email, signedInAt, mfa, provider });
  }

  // Puts one question to the policy. An error, no answer in time or an answer
  // that isn't one of those above throws, and the request is refused (SC-X.2).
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

  async function authenticate(req, _res, next) {
    if (!req.session) return refuse(req, next, req.sessionError ?? new InvalidTokenError("not_identified"));
    try {
      req.caller = await resolveCaller(req.session);
      // The first of two layers that keep a view read-only, on every route there is or
      // will be. The other is the policy (SC-ADM-2.1).
      if (req.session.view && !["GET", "HEAD"].includes(req.method)) {
        await record(req, `${req.method} ${req.route.path}`, true);
        log("authz.refused", { requestId: req.id, operation: req.route.path, reason: "read_only_view", staff: req.session.subject });
        return next(notFound());
      }
      return next();
    } catch (error) {
      return refuse(req, next, error);
    }
  }

  return {
    // Reads the token or cookie, so the rate limit can count the person. Refusing a bad
    // one is left to `authenticate`, after the limit has counted the request.
    async identify(req, _res, next) {
      try {
        req.session = await sessionOf(req);
      } catch (error) {
        req.sessionError = error;
      }
      return next();
    },

    // People and API tokens. Only in front of `authorize`, which knows what a token may do.
    authenticate,

    // For what a view opens outside of `authorize`.
    async recordSelf(req, _res, next) {
      try {
        if (req.session.view) await record(req, "getMe");
        return next();
      } catch (error) {
        return refuse(req, next, error);
      }
    },

    // A member's own cookie, for signing out.
    async requireMember(req, _res, next) {
      try {
        req.member = await sessions.read("member", req);
        if (!req.member) throw new InvalidTokenError("no_session");
        sessions.assertOwnOrigin(req);
        return next();
      } catch (error) {
        return refuse(req, next, error);
      }
    },

    // Only a session that began at the staff realm, with a passkey, checked here on every
    // request (SC-ADM-1.1). No token opens these routes, and neither does a member's session.
    async requireStaff(req, _res, next) {
      try {
        const staff = await sessions.read("staff", req);
        if (staff?.kind !== "staff" || staff.mfa !== true) throw new InvalidTokenError("no_staff_session");
        sessions.assertOwnOrigin(req);
        if (staff.impersonation && staff.impersonation.expiresAt <= now()) delete staff.impersonation;
        req.staff = staff;
        return next();
      } catch (error) {
        return refuse(req, next, error);
      }
    },

    // People only, for operations that no policy covers because they aren't inside an
    // organization.
    authenticatePerson: (req, res, next) => (isApiToken(req.session)
      ? refuse(req, next, new InvalidTokenError("api_token_not_accepted")) : authenticate(req, res, next)),

    // Not a member, not the right role or scope and no such organization all look
    // the same: 404 (SC-X.1). The wrong kind of credential is a 401, whatever the
    // organization.
    authorize(operation) {
      return async function enforcePolicy(req, _res, next) {
        const membership = req.caller.memberships.find((entry) => entry.organizationPublicId === req.params.orgId);
        let decision = "not_found";
        try {
          if (membership || isApiToken(req.session)) decision = await ask({ operation, role: membership?.role ?? null, session: req.session });
          // Before anything is shown. If it can't be written down, nothing is.
          if (membership && req.session.view) await record(req, operation, decision !== "allow");
          if (decision === "allow" && !membership) decision = "not_found";
        } catch (error) {
          return refuse(req, next, error);
        }
        if (decision === "allow") {
          req.membership = membership;
          // For an operation that carries out others, such as bulkInvoices.
          req.allows = async (other) =>
            await ask({ operation: other, role: membership.role, session: req.session }).catch((error) => { throw unavailable(error); }) === "allow";
          // The person in every other event is the one who created the key. This says
          // that it was the key.
          if (req.caller.apiKey) log("api_key.used", { requestId: req.id, operation, apiKeyId: req.caller.apiKey.publicId, organizationId: membership.organizationPublicId });
          return next();
        }
        log("authz.refused", {
          requestId: req.id, operation, reason: decision, userId: req.caller.user?.publicId, apiKeyId: req.caller.apiKey?.publicId,
          organizationId: membership?.organizationPublicId,
        });
        return next({ mfa_required: mfaRequired, unauthorized }[decision]?.() ?? notFound());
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
