"""Small helpers: Keycloak's admin API, and a browser that fills in login forms."""
import base64, json, re, secrets, time
from urllib.parse import urlparse, parse_qs, urljoin, quote
import requests, jwt
from bs4 import BeautifulSoup

class Admin:
    def __init__(s, base): s.base, s.exp = base, 0
    def call(s, m, path, body=None, ok=(200, 201, 204)):
        if time.time() > s.exp:
            t = requests.post(f"{s.base}/realms/master/protocol/openid-connect/token", data=dict(grant_type="password", client_id="admin-cli", username="admin", password="spike-admin-pw")).json()
            s.tok, s.exp = t["access_token"], time.time() + 40
        r = requests.request(m, f"{s.base}/admin/realms{path}", json=body, headers={"Authorization": "Bearer " + s.tok})
        if r.status_code not in ok: raise RuntimeError(f"{m} {path} -> {r.status_code} {r.text[:300]}")
        return r.json() if r.text and "json" in r.headers.get("content-type", "") else r
    def client(s, realm, cid, redirect, secret="spike-client-pw", mappers=()):
        s.call("POST", f"/{realm}/clients", dict(clientId=cid, secret=secret, redirectUris=[redirect], standardFlowEnabled=True, protocolMappers=list(mappers)))
    def user(s, realm, email, password=None, actions=()):
        s.call("POST", f"/{realm}/users", dict(username=email, email=email, emailVerified=True, enabled=True, firstName="F", lastName="L", requiredActions=list(actions),
            credentials=[dict(type="password", value=password, temporary=False)] if password else []))
        return s.call("GET", f"/{realm}/users?exact=true&email={quote(email)}")[0]["id"]
    def flow(s, realm, alias, steps):
        """steps: (provider, requirement[, config]) or (name, requirement, [steps])"""
        s.call("POST", f"/{realm}/authentication/flows", dict(alias=alias, providerId="basic-flow", topLevel=True, builtIn=False))
        s._fill(realm, alias, alias, steps)
    def _fill(s, realm, top, parent, steps):
        for st in steps:
            name, req = st[0], st[1]; extra = st[2] if len(st) > 2 else None
            sub = isinstance(extra, list)
            if sub: s.call("POST", f"/{realm}/authentication/flows/{quote(parent)}/executions/flow", dict(alias=name, type="basic-flow", provider="registration-page-form", description=""))
            else: s.call("POST", f"/{realm}/authentication/flows/{quote(parent)}/executions/execution", dict(provider=name))
            ex = [e for e in s.call("GET", f"/{realm}/authentication/flows/{quote(parent)}/executions") if (e.get("displayName") == name if sub else e.get("providerId") == name)][-1]
            ex["requirement"] = req; s.call("PUT", f"/{realm}/authentication/flows/{quote(parent)}/executions", ex, ok=(200, 202, 204))
            if isinstance(extra, dict): s.call("POST", f"/{realm}/authentication/executions/{ex['id']}/config", dict(alias=f"{top}-{name}-{secrets.token_hex(2)}", config=extra))
            if sub: s._fill(realm, top, name, extra)

class Browser:
    """Follows redirects and answers forms. `answers` maps a field name to a value or function."""
    def __init__(s): s.s = requests.Session(); s.log = []
    def login(s, realm="duebird", client="duebird-web", hint=None, base="http://kc:8080", answers=None, **params):
        q = dict(client_id=client, response_type="code", scope="openid", redirect_uri="http://app.test/cb", state="x", nonce="n", **params)
        if hint: q["kc_idp_hint"] = hint
        r = s.s.get(f"{base}/realms/{realm}/protocol/openid-connect/auth", params=q, allow_redirects=False); s.log = []
        for _ in range(25):
            if r.is_redirect:
                u = urljoin(r.url, r.headers["location"])
                if u.startswith("http://app.test"):
                    p = parse_qs(urlparse(u).query)
                    if "code" not in p: return dict(error=p.get("error_description", p.get("error"))[0])
                    t = requests.post(f"{base}/realms/{realm}/protocol/openid-connect/token", data=dict(grant_type="authorization_code", code=p["code"][0], redirect_uri="http://app.test/cb", client_id=client, client_secret="spike-client-pw")).json()
                    c = jwt.decode(t["id_token"], options={"verify_signature": False}); c["_action"] = p.get("kc_action_status", [None])[0]; c["_access"] = t["access_token"]; return c
                r = s.s.get(u, allow_redirects=False); continue
            soup = BeautifulSoup(r.text, "html.parser"); title = (soup.select_one("#kc-page-title") or soup.title); title = title.get_text(" ", strip=True) if title else "?"
            msg = soup.select_one(".alert-error, #kc-error-message, .pf-m-danger, #input-error"); s.log.append(title + (f" [{msg.get_text(' ', strip=True)[:120]}]" if msg else ""))
            form = next((f for f in soup.find_all("form") if f.get("action")), None)
            if not form: return dict(stopped=s.log[-1])
            data = {i["name"]: i.get("value", "") for i in form.find_all("input") if i.get("name") and i.get("type") not in ("checkbox", "submit")}
            btn = [(b.get("name"), b.get("value")) for b in form.find_all(["button", "input"]) if b.get("type") == "submit" and b.get("name")]
            sig = title + form["action"].split("?")[0]
            hit = False
            for k, v in (answers or {}).items():
                if k in data: data[k] = v(data, r.text) if callable(v) else v; hit = True
                for bn, bv in btn:
                    if k == f"button:{bv}": data[bn] = bv; hit = True
            if not hit or s.log.count(s.log[-1]) > 2: return dict(stopped=f"form '{s.log[-1]}' fields {sorted(data)} buttons {[b[1] for b in btn]}")
            r = s.s.post(urljoin(r.url, form["action"]), data=data, allow_redirects=False)
        return dict(stopped="too many steps")

def show(c):
    if "error" in c or "stopped" in c: return "NO SESSION: " + str(c)
    return f"SESSION user={c['email']} provider={c.get('identity_provider', 'none (direct)')} acr={c.get('acr')}"
