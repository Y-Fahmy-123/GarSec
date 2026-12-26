package test.duebird.keycloak;

import org.keycloak.authentication.Authenticator;
import org.keycloak.authentication.authenticators.conditional.ConditionalLoaAuthenticatorFactory;
import org.keycloak.models.KeycloakSession;

public class MfaConditionFactory extends ConditionalLoaAuthenticatorFactory {
    @Override
    public String getId() {
        return "duebird-mfa-condition";
    }

    @Override
    public String getDisplayType() {
        return "Condition - Duebird MFA";
    }

    @Override
    public String getHelpText() {
        return "Runs when the account has a one-time code set up, or the client asked for it.";
    }

    @Override
    public Authenticator create(KeycloakSession session) {
        return new MfaCondition(session);
    }
}
