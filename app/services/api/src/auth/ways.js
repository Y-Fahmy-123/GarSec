// The three ways to sign in with a browser, for createSignIn. Members come back to one
// address and staff to another, each with a client and a realm of their own.
export function signInWays({ keycloak: { direct, sso, staff }, signIn: { memberSecret, staffSecret }, appUrl, apiUrl }, { verifyToken, verifyStaffToken }) {
  const member = ({ realm, issuer }) => ({
    session: "member", issuer, client: { realm, id: "duebird-web", secret: memberSecret }, callback: `${apiUrl}/v1/auth/callback`, home: `${appUrl}/`, verify: verifyToken });
  return {
    member: member(direct),
    sso: member(sso),
    staff: {
      session: "staff", issuer: staff.issuer, client: { realm: staff.realm, id: "duebird-admin", secret: staffSecret },
      callback: `${apiUrl}/internal/staff/callback`, home: `${appUrl}/staff`, verify: verifyStaffToken,
      parameters: { acr_values: "passkey" } },
  };
}
