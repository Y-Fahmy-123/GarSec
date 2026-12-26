package test.duebird.keycloak;

import java.util.List;
import org.keycloak.models.UserModel;

final class Accounts {
    private Accounts() {}

    /**
     * Called when someone has just proved that they own the account's email. If
     * nobody had before, whoever set a password or code on the account may be a
     * stranger who signed up with this address, so those are removed first
     * (T-IDN-28).
     */
    static void confirmEmail(UserModel user) {
        if (user.isEmailVerified()) return;
        List<String> credentials = user.credentialManager().getStoredCredentialsStream()
            .map(credential -> credential.getId()).toList();
        credentials.forEach(user.credentialManager()::removeStoredCredentialById);
        user.setEmailVerified(true);
        user.removeRequiredAction(UserModel.RequiredAction.VERIFY_EMAIL);
    }
}
