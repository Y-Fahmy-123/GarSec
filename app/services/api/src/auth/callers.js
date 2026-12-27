// From a verified token to the caller: the person, and the organizations this
// session opens. It's looked up on every request and never remembered, so a
// changed role or a removal counts at once (SC-ORG-4.1).
import { isApiToken } from "./policy.js";
import { InvalidTokenError } from "./tokens.js";

export const domainOf = (email) => email.slice(email.lastIndexOf("@") + 1);

export function createCallerResolver({ database, domains }) {
  // A direct sign-in opens every organization the person belongs to, except
  // those that enforce single sign-on for their email domain (SC-SSO-1.6).
  async function resolveDirect(session) {
    const found = await database.resolveCaller(session.subject);
    // An account without a person yet can still accept an invite.
    if (!found) return { user: null, memberships: [] };
    assertStillSignedIn(session, found.sessionsEndedAt);
    return { user: found.user, memberships: found.memberships };
  }

  // A sign-in through an organization's provider opens that organization only,
  // and only for an email in a domain it has verified (SC-SSO-1.1, SC-SSO-1.4).
  async function resolveSso(session) {
    const organizationId = await database.resolveSsoOrganization(session.provider);
    if (!organizationId) throw new InvalidTokenError("unknown_provider");
    if (!await domains.isVerified({ organizationId }, domainOf(session.email))) {
      throw new InvalidTokenError("domain_not_verified");
    }
    return database.withOrganization({ organizationId }, async ({ organization, members, sso }) => {
      const { publicId, name } = await organization.get();
      const scope = { organizationId, organizationPublicId: publicId };
      let userId = await sso.findIdentity(session.subject);
      if (!userId) {
        // First time: this organization's member with that email, in this
        // organization. The person's own account isn't touched or linked.
        const match = await members.findByEmail(session.email);
        if (!match) return { user: null, memberships: [], scope };
        userId = String(match.userId);
        await sso.addIdentity({ subject: session.subject, userId });
      }
      assertStillSignedIn(session, await sso.sessionsEndedAt(userId));
      const member = await members.findByUser(userId);
      if (!member) return { user: null, memberships: [], scope };
      return {
        user: { id: userId, publicId: member.userPublicId, email: member.email, displayName: member.displayName },
        memberships: [Object.freeze({ ...scope, organizationName: name, role: member.role })],
        scope,
      };
    });
  }

  // Staff who see the product as a member (ADR-008): that member's role, looked up now, in
  // the one organization that was asked for, whatever else the person belongs to
  // (SC-ADM-2.3). Over once the person is no longer a member.
  const resolveView = ({ view: { organizationId, userPublicId } }) =>
    database.withOrganization({ organizationId }, async ({ organization, members }) => {
      const member = await members.findByPublicUser(userPublicId);
      if (!member) throw new InvalidTokenError("no_longer_a_member");
      const { publicId, name } = await organization.get();
      const scope = { organizationId, organizationPublicId: publicId };
      return {
        user: { id: String(member.userId), publicId: member.userPublicId, email: member.email, displayName: member.displayName },
        memberships: [Object.freeze({ ...scope, organizationName: name, role: member.role })], scope };
    });

  // An API token opens the organization of its key and nothing else, and acts in the
  // name of whoever created the key. It has no role: its scopes decide (policy.js). A
  // key that was revoked or has expired takes its tokens with it at once.
  async function resolveApiKey({ subject: keyId }) {
    const organizationId = await database.resolveApiKey(keyId);
    if (!organizationId) throw new InvalidTokenError("key_not_active");
    return database.withOrganization({ organizationId }, async ({ organization, apiKeys }) => {
      const { publicId, name } = await organization.get();
      const key = await apiKeys.find(keyId);
      const scope = { organizationId, organizationPublicId: publicId };
      return {
        user: { id: String(key.creatorId), publicId: key.creatorPublicId, displayName: key.creatorDisplayName },
        apiKey: { id: String(key.id), publicId: keyId },
        memberships: [Object.freeze({ ...scope, organizationName: name, role: null })],
        scope,
      };
    });
  }

  const resolve = (session) => {
    if (isApiToken(session)) return resolveApiKey(session);
    if (session.view) return resolveView(session);
    return session.provider ? resolveSso(session) : resolveDirect(session);
  };

  return async function resolveCaller(session) {
    const caller = await resolve(session);
    // `scope`: the only organization this session may ever act in, or null.
    return Object.freeze({ session, scope: null, apiKey: null, ...caller });
  };
}

// Token times are whole seconds, so the second in which access ended is refused.
function assertStillSignedIn({ signedInAt }, endedAt) {
  if (endedAt && signedInAt <= Math.floor(new Date(endedAt).getTime() / 1000)) throw new InvalidTokenError("session_ended");
}
