package test.duebird.keycloak;

import org.keycloak.authentication.AuthenticationFlowContext;
import org.keycloak.authentication.authenticators.conditional.ConditionalLoaAuthenticator;
import org.keycloak.authentication.authenticators.util.AcrStore;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.credential.OTPCredentialModel;

/**
 * Asks for a one-time code when the account has one set up, however the person
 * signed in (SC-AUTH-2.2), or when the client asked for `acr_values=mfa`.
 * Keycloak's own condition does only the second. Like that one, it records the
 * level reached, which the API reads from the token's `acr` claim.
 */
public class MfaCondition extends ConditionalLoaAuthenticator {
    private static final int MFA_LEVEL = 2;

    public MfaCondition(KeycloakSession session) {
        super(session);
    }

    @Override
    public boolean matchCondition(AuthenticationFlowContext context) {
        AcrStore levels = new AcrStore(context.getSession(), context.getAuthenticationSession());
        return levels.getRequestedLevelOfAuthentication(context.getTopLevelFlow()) >= MFA_LEVEL
            || (context.getUser() != null
                && context.getUser().credentialManager().isConfiguredFor(OTPCredentialModel.TYPE));
    }
}
