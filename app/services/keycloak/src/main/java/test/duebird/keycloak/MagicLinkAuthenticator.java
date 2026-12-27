package test.duebird.keycloak;

import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.UriBuilder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.jboss.logging.Logger;
import org.keycloak.authentication.AuthenticationFlowContext;
import org.keycloak.authentication.AuthenticationFlowError;
import org.keycloak.authentication.Authenticator;
import org.keycloak.authentication.actiontoken.resetcred.ResetCredentialsActionToken;
import org.keycloak.common.util.Time;
import org.keycloak.email.EmailException;
import org.keycloak.email.EmailSenderProvider;
import org.keycloak.models.DefaultActionTokenKey;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.models.RealmModel;
import org.keycloak.models.SingleUseObjectProvider;
import org.keycloak.models.UserModel;
import org.keycloak.models.utils.FormMessage;
import org.keycloak.models.utils.KeycloakModelUtils;
import org.keycloak.services.messages.Messages;
import org.keycloak.sessions.AuthenticationSessionCompoundId;
import org.keycloak.sessions.AuthenticationSessionModel;

/**
 * Signs a person in with a link sent to their email (AUTH-2). It takes the place
 * of "Send Reset Email" in the reset-credentials flow and uses the same signed,
 * single-use token, with three differences:
 *
 * - Opening the link shows which account it's for and waits for a click. Loading
 *   the page alone doesn't use it up (SC-AUTH-2.4).
 * - The answer, and the time it takes, are the same for unknown emails
 *   (SC-AUTH-2.3): mail is sent in the background.
 * - At most 5 links an hour for one account, refused silently
 *   (docs/01-requirements/sensitive-flows.md).
 */
public class MagicLinkAuthenticator implements Authenticator {
    private static final Logger LOG = Logger.getLogger(MagicLinkAuthenticator.class);
    private static final int LINKS_PER_HOUR = 5;

    // Bounded, so a flood of requests is dropped instead of filling the memory.
    private static final ThreadPoolExecutor MAIL = new ThreadPoolExecutor(
        2, 2, 1, TimeUnit.MINUTES, new ArrayBlockingQueue<>(200), task -> {
            Thread thread = new Thread(task, "duebird-magic-link-mail");
            thread.setDaemon(true);
            return thread;
        });

    @Override
    public void authenticate(AuthenticationFlowContext context) {
        if (openedFromLink(context)) {
            context.challenge(confirmPage(context));
            return;
        }
        UserModel user = context.getUser(); // null when the email is unknown
        if (user != null && user.isEnabled() && user.getEmail() != null && !user.getEmail().isBlank()) {
            if (withinLimit(context.getSession(), context.getRealm(), user)) {
                sendLink(context, user);
            } else {
                LOG.warnf("rate_limit.exceeded limit=magic-link user=%s", user.getId());
            }
        }
        context.forkWithSuccessMessage(new FormMessage(Messages.EMAIL_SENT));
    }

    @Override
    public void action(AuthenticationFlowContext context) {
        // Only the link's own session may confirm, not the one that asked for it.
        if (!openedFromLink(context)) {
            context.failure(AuthenticationFlowError.INVALID_CREDENTIALS);
            return;
        }
        Accounts.confirmEmail(context.getUser());
        context.success();
    }

    private static boolean openedFromLink(AuthenticationFlowContext context) {
        String subject = context.getAuthenticationSession().getAuthNote(DefaultActionTokenKey.ACTION_TOKEN_USER_ID);
        return subject != null && context.getUser() != null && subject.equals(context.getUser().getId());
    }

    private static Response confirmPage(AuthenticationFlowContext context) {
        return context.form()
            .setAttribute("maskedEmail", mask(context.getUser().getEmail()))
            .createForm("duebird-confirm-sign-in.ftl");
    }

    static String mask(String email) {
        int at = email.lastIndexOf('@');
        return at < 1 ? "***" : email.charAt(0) + "***" + email.substring(at);
    }

    // Each link takes one of five slots, and a slot is free again after an hour.
    private static boolean withinLimit(KeycloakSession session, RealmModel realm, UserModel user) {
        SingleUseObjectProvider slots = session.singleUseObjects();
        String key = "duebird-magic-link:" + sha256(realm.getId() + ":" + user.getId());
        for (int slot = 0; slot < LINKS_PER_HOUR; slot++) {
            if (slots.putIfAbsent(key + ":" + slot, 3600)) return true;
        }
        return false;
    }

    private static void sendLink(AuthenticationFlowContext context, UserModel user) {
        RealmModel realm = context.getRealm();
        AuthenticationSessionModel authSession = context.getAuthenticationSession();
        int lifespan = realm.getActionTokenGeneratedByUserLifespan(ResetCredentialsActionToken.TOKEN_TYPE);
        ResetCredentialsActionToken token = new ResetCredentialsActionToken(
            user.getId(), user.getEmail(), Math.toIntExact(Time.currentTimeSeconds() + lifespan),
            AuthenticationSessionCompoundId.fromAuthSession(authSession).getEncodedId(),
            authSession.getClient().getClientId());
        String link = UriBuilder.fromUri(context.getActionTokenUrl(
            token.serialize(context.getSession(), realm, context.getUriInfo()))).build().toString();
        long minutes = TimeUnit.SECONDS.toMinutes(lifespan);
        String text = "Someone asked to sign in to Duebird with this email address.\n\n"
            + "To sign in, open this link within " + minutes + " minutes:\n\n" + link + "\n\n"
            + "It works once. If this wasn't you, ignore this message.\n";
        String html = "<p>Someone asked to sign in to Duebird with this email address.</p>"
            + "<p><a href=\"" + link.replace("&", "&amp;") + "\">Sign in to Duebird</a></p>"
            + "<p>The link works once, within " + minutes + " minutes. If this wasn't you, ignore this message.</p>";

        KeycloakSessionFactory factory = context.getSession().getKeycloakSessionFactory();
        Map<String, String> smtp = Map.copyOf(realm.getSmtpConfig());
        String address = user.getEmail();
        String userId = user.getId();
        try {
            MAIL.execute(() -> KeycloakModelUtils.runJobInTransaction(factory, session -> {
                try {
                    session.getProvider(EmailSenderProvider.class)
                        .send(smtp, address, "Your Duebird sign-in link", text, html);
                } catch (EmailException e) {
                    LOG.errorf("auth.magic_link_mail_failed user=%s", userId);
                }
            }));
        } catch (RejectedExecutionException e) {
            LOG.errorf("auth.magic_link_mail_dropped user=%s", userId);
        }
    }

    private static String sha256(String value) {
        try {
            return HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public boolean requiresUser() {
        return false;
    }

    @Override
    public boolean configuredFor(KeycloakSession session, RealmModel realm, UserModel user) {
        return true;
    }

    @Override
    public void setRequiredActions(KeycloakSession session, RealmModel realm, UserModel user) {}

    @Override
    public void close() {}
}
