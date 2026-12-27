// An organization's own identity provider (SSO-1). It's set up in the
// duebird-sso realm, whose accounts are never linked to anyone's direct account
// (ADR-005, spike 4). Which organization it opens is decided in auth/callers.js.
import { randomUUID, X509Certificate } from "node:crypto";
import { badRequest } from "../errors.js";
import { providerAlias } from "../auth/tokens.js";
import { OutboundError } from "../http/safe-client.js";

const EMAIL_CLAIMS = ["email", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"];

export function createSsoSettings({ database, keycloak, publicHttp, ssoIssuer, notifyOwners, log }) {
  // Reads the provider's own description and checks every address in it before
  // Keycloak gets it, because Keycloak doesn't use our safe client (ADR-005).
  async function discover(issuer) {
    let metadata;
    try {
      const { status, text } = await publicHttp.get(`${issuer}/.well-known/openid-configuration`);
      if (status !== 200) throw badRequest();
      metadata = JSON.parse(text);
      if (metadata?.issuer !== issuer) throw badRequest();
      // The endpoints the browser is sent to. Keycloak fetches the JWKS itself over its own
      // connection, so it isn't part of the browser-facing redirect surface checked here.
      for (const key of ["authorization_endpoint", "token_endpoint"]) await publicHttp.check(metadata[key]);
    } catch (error) {
      // One answer for every failure, so it can't be used to look around
      // Duebird's network (T-IDN-21).
      if (error instanceof OutboundError || error instanceof SyntaxError || error instanceof TypeError) throw badRequest();
      throw error;
    }
    return metadata;
  }

  async function oidcProvider({ issuer, clientId, clientSecret }, version) {
    const metadata = await discover(issuer);
    return {
      providerId: "oidc",
      config: {
        clientId, clientSecret, clientAuthMethod: "client_secret_post", issuer,
        authorizationUrl: metadata.authorization_endpoint, tokenUrl: metadata.token_endpoint, jwksUrl: metadata.jwks_uri,
        useJwksUrl: "true", validateSignature: "true", pkceEnabled: "true", pkceMethod: "S256",
        disableUserInfo: "true", defaultScope: "openid email profile",
      },
      mappers: [{
        name: "username", identityProviderMapper: "oidc-username-idp-mapper",
        config: { syncMode: "INHERIT", target: "LOCAL", template: `\${ALIAS}.${version}.\${CLAIM.sub}` },
      }],
    };
  }

  // Keycloak never calls a SAML provider: everything comes through the browser,
  // signed with the certificate given here.
  function samlProvider({ issuer, signOnUrl, certificate }, version) {
    let signingCertificate;
    try {
      signingCertificate = new X509Certificate(certificate).raw.toString("base64");
    } catch {
      throw badRequest();
    }
    return {
      providerId: "saml",
      config: {
        entityId: ssoIssuer, idpEntityId: issuer, singleSignOnServiceUrl: signOnUrl, signingCertificate,
        validateSignature: "true", wantAssertionsSigned: "true", postBindingResponse: "true", postBindingAuthnRequest: "true",
        nameIDPolicyFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent", principalType: "SUBJECT",
      },
      mappers: [
        {
          name: "username", identityProviderMapper: "saml-username-idp-mapper",
          config: { syncMode: "INHERIT", target: "LOCAL", template: `\${ALIAS}.${version}.\${NAMEID}` },
        },
        ...EMAIL_CLAIMS.map((claim) => ({
          name: `email-${claim}`.slice(0, 60), identityProviderMapper: "saml-user-attribute-idp-mapper",
          config: { syncMode: "INHERIT", "attribute.name": claim, "user.attribute": "email" },
        })),
      ],
    };
  }

  async function present(membership) {
    const alias = providerAlias(membership.organizationPublicId);
    const { config, domains } = await database.withOrganization(membership, async (repositories) => ({
      config: await repositories.sso.get(), domains: await repositories.domains.list(),
    }));
    return {
      enabled: Boolean(config),
      ...(config && { protocol: config.protocol, issuer: config.issuer }),
      ...(config?.clientId && { clientId: config.clientId }),
      enforced: config?.enforced ?? false,
      verifiedDomains: domains.filter(({ status }) => status === "verified").map(({ domain }) => domain),
      redirectUri: `${ssoIssuer}/broker/${alias}/endpoint`,
      providerAlias: alias,
    };
  }

  return {
    get: ({ membership }) => present(membership),

    async save({ membership, settings, actor }, requestId) {
      const { protocol = "oidc", enforced = false } = settings;
      const issuer = protocol === "oidc" ? settings.issuer.replace(/\/$/, "") : settings.issuer;
      const current = await database.withOrganization(membership, ({ sso }) => sso.get());
      const keep = current?.protocol === protocol && current.issuer === issuer;
      const version = keep ? current.version : randomUUID();
      const provider = protocol === "oidc"
        ? await oidcProvider({ ...settings, issuer }, version) : samlProvider(settings, version);
      await keycloak.saveProvider(providerAlias(membership.organizationPublicId), provider, { keep });
      await database.withOrganization(membership, ({ sso }) =>
        sso.save({ protocol, issuer, clientId: settings.clientId, enforced, version }));
      log("sso.configured", { requestId, organizationId: membership.organizationPublicId, actor, protocol, enforced });
      notifyOwners(membership, "The single sign-on settings were changed.", requestId);
      return present(membership);
    },
  };
}
