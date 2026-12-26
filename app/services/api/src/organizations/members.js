// Members and their roles (ORG-3), and the invites that add them (ORG-2).
import { ApiError, badRequest, notFound, unauthorized } from "../errors.js";
import { describeError } from "../log.js";
import { hashToken, newToken } from "../random.js";
import { nameFrom } from "./signup.js";

const INVITE_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const lastOwner = () => new ApiError(400, "last_owner", "An organization needs at least one owner.");

const present = (member) => ({
  id: member.publicId,
  user: { id: member.userPublicId, displayName: member.displayName },
  email: member.email,
  role: member.role,
  joinedAt: member.joinedAt,
});

export function createMembers({ database, keycloak, mailer, notifyOwners, log }) {
  // The database already refuses the old sessions. This also signs the person
  // out at Keycloak, so their next sign-in is a real one.
  function signOut(member, ssoSubjects, requestId) {
    keycloak.endSessions({ subject: member.keycloakSubject, ssoSubjects }).catch((error) =>
      log("auth.sign_out_failed", { requestId, userId: member.userPublicId, ...describeError(error) }));
  }

  return {
    list: ({ membership }) => database.withOrganization(membership, async ({ members }) => (await members.list()).map(present)),

    async changeRole({ membership, memberId, role, keepApiKeyIds = [], actor }, requestId) {
      // There are no API keys yet, so any ID here is someone else's or made up.
      if (keepApiKeyIds.length > 0) throw badRequest();
      const { member, previous, ssoSubjects } = await database.withOrganization(membership, async ({ members }) => {
        const lastOne = await members.isLastOwner(memberId);
        const before = await members.find(memberId);
        if (!before) throw notFound();
        if (!await members.setRole(memberId, role)) return { member: before }; // nothing to change
        if (lastOne) throw lastOwner(); // undoes the change
        const subjects = await members.endSessions(before.userId);
        return { member: { ...before, role }, previous: before.role, ssoSubjects: subjects };
      });
      if (ssoSubjects) {
        log("member.role_changed", {
          requestId, organizationId: membership.organizationPublicId, actor, target: member.userPublicId, from: previous, to: role });
        signOut(member, ssoSubjects, requestId);
        notifyOwners(membership, `A member's role changed from ${previous} to ${role}.`, requestId);
      }
      return present(member);
    },

    async remove({ membership, memberId, actor }, requestId) {
      const { member, ssoSubjects } = await database.withOrganization(membership, async ({ members }) => {
        const lastOne = await members.isLastOwner(memberId);
        const found = await members.find(memberId);
        if (!found) throw notFound();
        if (lastOne) throw lastOwner();
        const subjects = await members.endSessions(found.userId);
        await members.remove(found);
        return { member: found, ssoSubjects: subjects };
      });
      log("member.removed", { requestId, organizationId: membership.organizationPublicId, actor, target: member.userPublicId });
      signOut(member, ssoSubjects, requestId);
    },

    // The answer is the same whether or not the address has an account or is
    // already a member. What depends on that happens after it, unseen.
    async invite({ membership, email, role, inviter }, requestId) {
      const token = newToken();
      const address = email.toLowerCase();
      const invite = await database.withOrganization(membership, ({ invites }) => invites.create({
        email: address, role, tokenHash: hashToken(token), invitedBy: inviter.id, lifetimeSeconds: INVITE_LIFETIME_SECONDS,
      }));
      const fields = { requestId, organizationId: membership.organizationPublicId, invite: invite.publicId };
      log("member.invited", { ...fields, actor: inviter.publicId, role });
      // Without an account the person couldn't sign in to accept. A new one has
      // no password: an emailed link is the way in, and proves the address.
      keycloak.ensureAccount(address, { verified: false })
        .then(() => mailer.invite({ email: address, token, organizationName: membership.organizationName, role }))
        .then(() => log("member.invite_sent", fields), (error) => log("member.invite_failed", { ...fields, ...describeError(error) }));
      return { id: invite.publicId, email: invite.email, role: invite.role, expiresAt: invite.expiresAt };
    },

    // Only for the invited, verified address (SC-ORG-2.1). Wrong person, used,
    // expired and unknown all get the same answer.
    async accept({ caller, token }, requestId) {
      const tokenHash = hashToken(token);
      const organizationId = await database.resolveInvite(tokenHash);
      const outside = caller.scope && caller.scope.organizationId !== organizationId;
      if (!organizationId || outside) {
        log("member.join_refused", { requestId });
        throw notFound();
      }
      const { session } = caller;
      const result = await database.withOrganization({ organizationId }, async ({ invites, users, members, sso, organization }) => {
        const invite = await invites.accept({ tokenHash, email: session.email });
        if (!invite) return null;
        const person = { email: session.email, displayName: nameFrom(session.email) };
        let userId = caller.user?.id;
        if (!userId) {
          userId = await users.register(session.provider ? person : { ...person, keycloakSubject: session.subject });
          if (session.provider) await sso.addIdentity({ subject: session.subject, userId });
        }
        await members.add({ userId, role: invite.role });
        return { member: await members.findByUser(userId), organizationId: (await organization.get()).publicId };
      });
      if (!result) {
        log("member.join_refused", { requestId });
        throw notFound();
      }
      log("member.joined", { requestId, organizationId: result.organizationId, target: result.member.userPublicId });
      return present(result.member);
    },

    // Who is signed in, and what this session opens.
    describe(caller) {
      if (!caller.user) throw unauthorized();
      const { user, memberships } = caller;
      return {
        user: { id: user.publicId, displayName: user.displayName },
        email: user.email,
        memberships: memberships.map((entry) => ({ orgId: entry.organizationPublicId, orgName: entry.organizationName, role: entry.role })),
      };
    },
  };
}
