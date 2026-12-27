package test.duebird.keycloak;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.ws.rs.core.Response;
import java.io.IOException;
import org.jboss.logging.Logger;
import org.keycloak.authentication.AuthenticationFlowContext;
import org.keycloak.authentication.AuthenticationFlowError;
import org.keycloak.authentication.authenticators.broker.AbstractIdpAuthenticator;
import org.keycloak.authentication.authenticators.broker.util.SerializedBrokeredIdentityContext;
import org.keycloak.broker.oidc.AbstractOAuth2IdentityProvider;
import org.keycloak.broker.oidc.OIDCIdentityProvider;
import org.keycloak.broker.provider.BrokeredIdentityContext;
import org.keycloak.http.simple.SimpleHttp;
import org.keycloak.http.simple.SimpleHttpResponse;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.UserModel;
import org.keycloak.social.github.GitHubIdentityProvider;
import org.keycloak.util.JsonSerialization;

/**
 * First step of the first sign-in through Google or GitHub. It lets the flow go
 * on, to create an account or link an existing one by email, only if the
 * provider says that it has verified that email. Without this, anyone could add
 * a victim's address to their own GitHub account and be linked to the victim's.
 *
 * Keycloak doesn't check this itself: it takes GitHub's primary address whether
 * or not it's verified. Anything unclear counts as not verified.
 */
public class VerifiedEmailAuthenticator extends AbstractIdpAuthenticator {
    private static final Logger LOG = Logger.getLogger(VerifiedEmailAuthenticator.class);

    @Override
    protected void authenticateImpl(AuthenticationFlowContext context,
            SerializedBrokeredIdentityContext serialized, BrokeredIdentityContext identity) {
        String email = identity.getEmail();
        if (email == null || email.isBlank() || !verifiedByProvider(context.getSession(), identity, email)) {
            LOG.warnf("auth.social_refused provider=%s reason=email_not_verified", identity.getIdpConfig().getAlias());
            context.getEvent().error("email_not_verified");
            context.failureChallenge(AuthenticationFlowError.IDENTITY_PROVIDER_ERROR, context.form()
                .setError("socialEmailNotVerified")
                .createErrorPage(Response.Status.FORBIDDEN));
            return;
        }
        UserModel existing = context.getSession().users().getUserByEmail(context.getRealm(), email);
        if (existing != null) Accounts.confirmEmail(existing);
        context.success();
    }

    @Override
    protected void actionImpl(AuthenticationFlowContext context,
            SerializedBrokeredIdentityContext serialized, BrokeredIdentityContext identity) {
        authenticateImpl(context, serialized, identity);
    }

    private static boolean verifiedByProvider(KeycloakSession session, BrokeredIdentityContext identity, String email) {
        try {
            if ("github".equals(identity.getIdpConfig().getProviderId())) return verifiedByGitHub(session, identity, email);
            Object idToken = identity.getContextData().get(OIDCIdentityProvider.VALIDATED_ID_TOKEN);
            if (idToken == null) return false;
            return matches(JsonSerialization.mapper.valueToTree(idToken), "email_verified", email);
        } catch (Exception e) {
            LOG.warnf("auth.social_check_failed provider=%s error=%s",
                identity.getIdpConfig().getAlias(), e.getClass().getSimpleName());
            return false;
        }
    }

    private static boolean verifiedByGitHub(KeycloakSession session, BrokeredIdentityContext identity, String email)
            throws IOException {
        Object token = identity.getContextData().get(AbstractOAuth2IdentityProvider.FEDERATED_ACCESS_TOKEN);
        if (token == null || !(identity.getIdp() instanceof GitHubIdentityProvider github)) return false;
        String url = github.getConfig().getConfig().get("emailUrl"); // filled in by that provider
        try (SimpleHttpResponse response = SimpleHttp.create(session).doGet(url)
                .header("Authorization", "Bearer " + token).header("Accept", "application/json").asResponse()) {
            if (response.getStatus() != 200) return false;
            for (JsonNode entry : response.asJson()) {
                if (matches(entry, "verified", email)) return true;
            }
            return false;
        }
    }

    private static boolean matches(JsonNode claims, String flag, String email) {
        JsonNode verified = claims.get(flag);
        return verified != null && verified.isBoolean() && verified.booleanValue()
            && email.equalsIgnoreCase(claims.path("email").asText(null));
    }

    @Override
    public boolean requiresUser() {
        return false;
    }

    @Override
    public boolean configuredFor(KeycloakSession session, RealmModel realm, UserModel user) {
        return true;
    }
}
