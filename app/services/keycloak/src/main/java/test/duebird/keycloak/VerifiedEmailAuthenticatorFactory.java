package test.duebird.keycloak;

import java.util.List;
import org.keycloak.Config;
import org.keycloak.authentication.Authenticator;
import org.keycloak.authentication.AuthenticatorFactory;
import org.keycloak.models.AuthenticationExecutionModel.Requirement;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.provider.ProviderConfigProperty;

public class VerifiedEmailAuthenticatorFactory implements AuthenticatorFactory {
    @Override
    public String getId() {
        return "duebird-verified-email";
    }

    @Override
    public Authenticator create(KeycloakSession session) {
        return new VerifiedEmailAuthenticator();
    }

    @Override
    public String getDisplayType() {
        return "Duebird verified email";
    }

    @Override
    public String getHelpText() {
        return "Stops a first social sign-in unless the provider has verified the email.";
    }

    @Override
    public String getReferenceCategory() {
        return null;
    }

    @Override
    public Requirement[] getRequirementChoices() {
        return new Requirement[] {Requirement.REQUIRED};
    }

    @Override
    public boolean isConfigurable() {
        return false;
    }

    @Override
    public boolean isUserSetupAllowed() {
        return false;
    }

    @Override
    public List<ProviderConfigProperty> getConfigProperties() {
        return List.of();
    }

    @Override
    public void init(Config.Scope config) {}

    @Override
    public void postInit(KeycloakSessionFactory factory) {}

    @Override
    public void close() {}
}
