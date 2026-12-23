"""The redesign: identities from tenants' providers live in their own realm and are never linked."""
import pyotp, requests
from kc import *
KC, IDP = Admin("http://kc:8080"), Admin("http://idp:8080")
for r in ("duebird-sso", "duebird-staff"):
    if any(x["realm"] == r for x in KC.call("GET", "")): KC.call("DELETE", f"/{r}")
if any(x["realm"] == "tenant-b" for x in IDP.call("GET", "")): IDP.call("DELETE", "/tenant-b")
IDP.call("POST", "", dict(realm="tenant-b", enabled=True, sslRequired="none")); IDP.client("tenant-b", "duebird", "http://kc:8080/*"); IDP.user("tenant-b", "bob@a-corp.test", "attacker-chosen")

note = dict(name="idp", protocol="openid-connect", protocolMapper="oidc-usersessionmodel-note-mapper", config={"user.session.note": "identity_provider", "claim.name": "identity_provider", "id.token.claim": "true", "access.token.claim": "true", "jsonType.label": "String"})
KC.call("POST", "", dict(realm="duebird-sso", enabled=True, sslRequired="none", registrationAllowed=False, resetPasswordAllowed=False, loginWithEmailAllowed=False, duplicateEmailsAllowed=True))
KC.client("duebird-sso", "duebird-web", "http://app.test/*", mappers=[note])
KC.flow("duebird-sso", "provider-only", [("auth-cookie", "ALTERNATIVE"), ("identity-provider-redirector", "ALTERNATIVE")])
KC.flow("duebird-sso", "never-link", [("idp-create-user-if-unique", "REQUIRED", {"require.password.update.after.registration": "false"})])
KC.call("PUT", "/duebird-sso", dict(browserFlow="provider-only", directGrantFlow="provider-only"))
for a in ("UPDATE_PASSWORD", "CONFIGURE_TOTP", "delete_credential"):
    ra = KC.call("GET", f"/duebird-sso/authentication/required-actions/{a}"); ra["enabled"] = False; KC.call("PUT", f"/duebird-sso/authentication/required-actions/{a}", ra)
for t in ("a", "b"):
    b = f"http://idp:8080/realms/tenant-{t}"; o = b + "/protocol/openid-connect"; al = f"org-{t}"
    KC.call("POST", "/duebird-sso/identity-provider/instances", dict(alias=al, providerId="oidc", enabled=True, trustEmail=False, firstBrokerLoginFlowAlias="never-link", updateProfileFirstLoginMode="off",
        config=dict(clientId="duebird", clientSecret="spike-client-pw", authorizationUrl=o + "/auth", tokenUrl=o + "/token", userInfoUrl=o + "/userinfo", issuer=b, jwksUrl=o + "/certs", useJwksUrl="true", validateSignature="true", clientAuthMethod="client_secret_post", defaultScope="openid email profile")))
    KC.call("POST", f"/duebird-sso/identity-provider/instances/{al}/mappers", dict(name="username", identityProviderAlias=al, identityProviderMapper="oidc-username-idp-mapper", config={"syncMode": "INHERIT", "template": "${ALIAS}.${CLAIM.sub}", "target": "LOCAL"}))

# ---- The rules the API applies when it creates a session. Everything else is Keycloak configuration.
VERIFIED = {"org-a": {"a-corp.test"}, "org-b": {"b-corp.test"}}
def api_session(c):
    if "iss" not in c: return "refused by Keycloak: " + str(c)
    realm = c["iss"].rsplit("/", 1)[1]
    if realm == "duebird": return "all of the user's organizations"
    if realm == "duebird-sso":
        p = c.get("identity_provider")
        if c["email"].split("@")[1] not in VERIFIED.get(p, ()): return f"REFUSED: {c['email']} isn't in a domain {p} has verified"
        return f"{p} only"
    return "REFUSED: not a customer realm"
def staff_route(token):
    keys = jwt.PyJWKClient("http://kc:8080/realms/duebird-staff/protocol/openid-connect/certs")
    try: jwt.decode(token, keys.get_signing_key_from_jwt(token).key, algorithms=["RS256"], issuer="http://kc:8080/realms/duebird-staff", options={"verify_aud": False}); return "ACCEPTED"
    except Exception as e: return f"refused ({type(e).__name__})"

att = lambda e, **k: {"username": e, "password": "attacker-chosen", **k}
real = KC.call("GET", "/duebird/users?exact=true&email=bob@a-corp.test")[0]["id"]
# Undo the damage the attack did in part 2, so this test starts clean.
KC.call("PUT", f"/duebird/users/{real}/reset-password", dict(type="password", value="bob-own-pw", temporary=False))
for x in KC.call("GET", f"/duebird/users/{real}/credentials"):
    if x["type"] == "otp": KC.call("DELETE", f"/duebird/users/{real}/credentials/{x['id']}")
before = KC.call("GET", f"/duebird/users/{real}/credentials")
go = lambda e, p: Browser().login(realm="duebird-sso", hint=p, answers=att(e))
print("REDESIGN: a separate realm for tenants' providers, no linking")
c = go("accountant@firm.test", "org-a"); print("1  provider A asserts accountant@firm.test ->", api_session(c))
c = go("bob@a-corp.test", "org-a"); print("2  provider A asserts bob@a-corp.test (domain verified) ->", api_session(c), "| is bob's real account:", c["sub"] == real)
d = go("bob@a-corp.test", "org-b"); print("2  provider B asserts bob@a-corp.test ->", api_session(d), "| separate from provider A's bob:", d["sub"] != c["sub"])
print("3  session scope comes from the realm and the identity_provider claim:", c["iss"].rsplit("/", 1)[1], c["identity_provider"])
for act in ("UPDATE_PASSWORD", "CONFIGURE_TOTP"):
    b = Browser(); b.login(realm="duebird-sso", hint="org-a", answers=att("bob@a-corp.test"))
    r = b.login(realm="duebird-sso", kc_action=act, answers={"password-new": lambda *_: "attacker-new-pw", "password-confirm": lambda *_: "attacker-new-pw"})
    print(f"4  attacker runs {act}: action status {r.get('_action')}, pages {b.log}")
for realm in ("duebird", "duebird-sso"): print(f"4  attacker's password on {realm}:", api_session(Browser().login(realm=realm, answers={"username": "bob@a-corp.test", "password": "attacker-new-pw"})))
print("4  bob's real credentials unchanged:", KC.call("GET", f"/duebird/users/{real}/credentials") == before)

# ---- Staff
KC.call("POST", "", dict(realm="duebird-staff", enabled=True, sslRequired="none", registrationAllowed=False, resetPasswordAllowed=False))
KC.client("duebird-staff", "duebird-web", "http://app.test/*")
KC.flow("duebird-staff", "password-and-mfa", [("auth-cookie", "ALTERNATIVE"), ("st-forms", "ALTERNATIVE", [("auth-username-password-form", "REQUIRED"), ("auth-otp-form", "REQUIRED")])])
KC.call("PUT", "/duebird-staff", dict(browserFlow="password-and-mfa")); KC.user("duebird-staff", "sam@duebird.test", "staff-pw")
b = Browser(); r = b.login(realm="duebird-staff", answers={"username": "sam@duebird.test", "password": "staff-pw"}); print("5  staff with a password only:", show(r))
sec = {}
def enrol(d, h):
    if "totpSecret" in d: sec["s"] = base64.b32encode(d["totpSecret"].encode()).decode()
    return pyotp.TOTP(sec["s"]).now()
b = Browser(); st = b.login(realm="duebird-staff", answers={"username": "sam@duebird.test", "password": "staff-pw", "totp": enrol}); print("5  staff after setting up MFA at first sign-in:", "session" if "_access" in st else st, "| on a staff route:", staff_route(st["_access"]))
print("5  provider A's token on a staff route:", staff_route(c["_access"]))
e = Browser().login(answers={"username": "bob@a-corp.test", "password": "bob-own-pw"}); print("5  a customer's token on a staff route:", staff_route(e["_access"]), "| in the customer app:", api_session(e))
