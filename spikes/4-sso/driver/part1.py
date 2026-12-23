import pyotp, sys, time, requests
from kc import *
for h in ("kc", "idp"):
    for _ in range(90):
        try: requests.get(f"http://{h}:8080/realms/master").raise_for_status(); break
        except Exception: time.sleep(1)
KC, IDP = Admin("http://kc:8080"), Admin("http://idp:8080")
for a in (KC, IDP): 
    for r in a.call("GET", ""):
        if r["realm"] != "master": a.call("DELETE", f"/{r['realm']}")

# --- Organization A's provider. Its administrator (the attacker) can create any user with any email.
IDP.call("POST", "", dict(realm="tenant-a", enabled=True, sslRequired="none"))
IDP.client("tenant-a", "duebird", "http://kc:8080/*")
for e in ("accountant@firm.test", "bob@a-corp.test", "stranger@other-corp.test"): IDP.user("tenant-a", e, "attacker-chosen")

# --- Duebird
note = dict(name="idp", protocol="openid-connect", protocolMapper="oidc-usersessionmodel-note-mapper", config={"user.session.note": "identity_provider", "claim.name": "identity_provider", "id.token.claim": "true", "access.token.claim": "true", "jsonType.label": "String"})
KC.call("POST", "", dict(realm="duebird", enabled=True, sslRequired="none", organizationsEnabled=True, attributes={"acr.loa.map": '{"password":1,"mfa":2}'}))
KC.client("duebird", "duebird-web", "http://app.test/*", mappers=[note])
acct = KC.user("duebird", "accountant@firm.test", "accountant-own-pw")
bob = KC.user("duebird", "bob@a-corp.test", "bob-own-pw")
OTP = pyotp.random_base32()

# First sign-in through a provider: unsafe (link by email) and safe (prove you own the account).
KC.flow("duebird", "autolink", [("idp-create-user-if-unique", "ALTERNATIVE", {"require.password.update.after.registration": "false"}), ("idp-auto-link", "ALTERNATIVE")])
KC.flow("duebird", "prove-ownership", [("idp-create-user-if-unique", "ALTERNATIVE", {"require.password.update.after.registration": "false"}),
    ("existing-account", "ALTERNATIVE", [("idp-confirm-link", "REQUIRED"), ("idp-username-password-form", "REQUIRED"),
        ("existing-otp", "CONDITIONAL", [("conditional-user-configured", "REQUIRED"), ("auth-otp-form", "REQUIRED")])])])
def provider(alias, flow, trust):
    b = "http://idp:8080/realms/tenant-a"; o = b + "/protocol/openid-connect"
    KC.call("POST", "/duebird/identity-provider/instances", dict(alias=alias, providerId="oidc", enabled=True, trustEmail=trust, firstBrokerLoginFlowAlias=flow, updateProfileFirstLoginMode="off",
        config=dict(clientId="duebird", clientSecret="spike-client-pw", authorizationUrl=o + "/auth", tokenUrl=o + "/token", userInfoUrl=o + "/userinfo", issuer=b, jwksUrl=o + "/certs", useJwksUrl="true", validateSignature="true", clientAuthMethod="client_secret_post", defaultScope="openid email profile")))
provider("a-unsafe", "autolink", True); provider("a-safe", "prove-ownership", False)
attacker = lambda e, **k: {"username": e, "password": "attacker-chosen", "button:linkAccount": 1, **k}

print("C1 CONTROL link by email. Attacker signs in through provider A as accountant@firm.test:")
c = Browser().login(hint="a-unsafe", answers=attacker("accountant@firm.test")); print("  ", show(c), "| the victim's own account:", c.get("sub") == acct)
KC.call("DELETE", f"/duebird/users/{acct}/federated-identity/a-unsafe", ok=(200, 204, 404))
print("1  safe flow, same attack:"); b = Browser(); c = b.login(hint="a-safe", answers=attacker("accountant@firm.test")); print("  ", show(c)); print("   pages:", b.log)

print("2  domain check with Organizations. Organization A has verified only a-corp.test:")
KC.call("POST", "/duebird/organizations", dict(name="Org A", alias="org-a", enabled=True, domains=[dict(name="a-corp.test", verified=True)]))
org = KC.call("GET", "/duebird/organizations")[0]["id"]
b = Browser(); print("   provider not tied to the organization, unknown person stranger@other-corp.test:", show(b.login(hint="a-safe", answers=attacker("stranger@other-corp.test"))))
s = KC.call("GET", "/duebird/users?exact=true&email=stranger@other-corp.test")
if s: KC.call("DELETE", f"/duebird/users/{s[0]['id']}")
KC.call("POST", f"/duebird/organizations/{org}/identity-providers", "a-safe")
i = KC.call("GET", "/duebird/identity-provider/instances/a-safe"); i["config"]["kc.org.domain"] = "a-corp.test"; KC.call("PUT", "/duebird/identity-provider/instances/a-safe", i)
b = Browser(); print("   provider tied to the organization, same person:", show(b.login(hint="a-safe", answers=attacker("stranger@other-corp.test"))), "| pages:", b.log)
print("   account created:", len(KC.call("GET", "/duebird/users?exact=true&email=stranger@other-corp.test")) == 1)
b = Browser(); print("   accountant@firm.test:", show(b.login(hint="a-safe", answers=attacker("accountant@firm.test"))), "| pages:", b.log)

print("2  legitimate link: bob@a-corp.test proves he owns his account with his own password:")
b = Browser(); seen = {"n": 0}
def pw(d, html): return "bob-own-pw" if "kc:8080" in html and "/realms/duebird/" in html else "attacker-chosen"
c = b.login(hint="a-safe", answers={"username": "bob@a-corp.test", "password": pw, "button:linkAccount": 1}); print("  ", show(c), "| pages:", b.log)

# --- Step-up: a level-2 sign-in needs a one-time code, and never offers to set one up.
KC.flow("duebird", "stepup", [("auth-cookie", "ALTERNATIVE"), ("identity-provider-redirector", "ALTERNATIVE"), ("su-forms", "ALTERNATIVE", [
    ("su-l1", "CONDITIONAL", [("conditional-level-of-authentication", "REQUIRED", {"loa-condition-level": "1", "loa-max-age": "36000"}), ("auth-username-password-form", "REQUIRED")]),
    ("su-l2", "CONDITIONAL", [("conditional-level-of-authentication", "REQUIRED", {"loa-condition-level": "2", "loa-max-age": "36000"}), ("auth-otp-form", "REQUIRED")])])])
KC.call("PUT", "/duebird", dict(browserFlow="stepup"))
print("3/4 the attacker now signs in as bob through provider A, then asks for MFA (bob has none):")
b = Browser(); c = b.login(hint="a-safe", answers=attacker("bob@a-corp.test")); print("   first sign-in:", show(c))
c = b.login(acr_values="mfa", answers={}); print("   asks for level mfa, provider session only:", show(c))
for act in ("CONFIGURE_TOTP", "UPDATE_PASSWORD"):
    b = Browser(); b.login(hint="a-safe", answers=attacker("bob@a-corp.test")); c = b.login(kc_action=act, answers={}); print(f"   asks Keycloak directly to run {act}:", show(c))
