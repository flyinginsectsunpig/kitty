package app.kitty.mail;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.keycloak.email.EmailException;
import org.keycloak.email.freemarker.FreeMarkerEmailTemplateProvider;
import org.keycloak.models.KeycloakSession;

/**
 * Keycloak's own email templates, except that kitty-mobile's verify-email and reset-password emails in realm kitty carry
 * a one-time code instead of a link. The link itself waits briefly in Keycloak's single-use store until the app redeems
 * the code (see KittyMailResourceProvider); every other email, client and realm is Keycloak's own, unchanged.
 */
public class KittyMailTemplateProvider extends FreeMarkerEmailTemplateProvider {

    public KittyMailTemplateProvider(KeycloakSession session) {
        super(session);
    }

    @Override
    public void sendVerifyEmail(String link, long expirationInMinutes) throws EmailException {
        if (!forKittyMobile(link)) {
            super.sendVerifyEmail(link, expirationInMinutes);
            return;
        }
        sendCode(MailCodes.VERIFY_EMAIL, link, expirationInMinutes, "Your Kitty verification code", "verify your email address");
    }

    @Override
    public void sendPasswordReset(String link, long expirationInMinutes) throws EmailException {
        if (!forKittyMobile(link)) {
            super.sendPasswordReset(link, expirationInMinutes);
            return;
        }
        sendCode(MailCodes.RESET_PASSWORD, link, expirationInMinutes, "Your Kitty password reset code", "reset your password");
    }

    /** Only realm kitty's action links whose query names exactly one client_id, and that one kitty-mobile. */
    private boolean forKittyMobile(String link) {
        if (realm == null || user == null || link == null || !MailCodes.REALM.equals(realm.getName())) return false;
        if (MailCodes.normalizeEmail(user.getEmail()) == null) return false;
        String query;
        try {
            query = new URI(link).getRawQuery();
        } catch (URISyntaxException e) {
            return false;
        }
        if (query == null) return false;
        int clientIds = 0;
        String clientId = null;
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            try {
                if (!"client_id".equals(URLDecoder.decode(eq < 0 ? pair : pair.substring(0, eq), StandardCharsets.UTF_8))) continue;
                clientId = eq < 0 ? "" : URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
            } catch (IllegalArgumentException e) {
                return false;
            }
            clientIds++;
        }
        return clientIds == 1 && MailCodes.CLIENT_ID.equals(clientId);
    }

    /** Stores the link under a fresh code for at most ten minutes (never longer than the link), then emails only the code. */
    private void sendCode(String purpose, String link, long expirationInMinutes, String subject, String action) throws EmailException {
        long minutes = Math.min(MailCodes.MAX_TTL_MINUTES, expirationInMinutes);
        if (minutes < 1) throw new EmailException("The link expires too soon to send a code for it.", null);
        String code = MailCodes.generate();
        String key = MailCodes.key(realm.getId(), purpose, MailCodes.normalizeEmail(user.getEmail()), code);
        session.singleUseObjects().put(key, minutes * 60, Map.of(MailCodes.NOTE_PURPOSE, purpose, MailCodes.NOTE_LINK, link));
        String shown = MailCodes.display(code);
        String expiry = minutes == 1 ? "1 minute" : minutes + " minutes";
        String text = """
                Your Kitty code to %s is:

                %s

                Enter it in the Kitty app. It works once and expires in %s.

                Never share this code: Kitty will never ask you for it. If you didn't ask for it, you can ignore this email.
                """.formatted(action, shown, expiry);
        String html = """
                <p>Your Kitty code to %s is:</p>
                <p style="font-size:24px;font-weight:bold;letter-spacing:2px;font-family:monospace">%s</p>
                <p>Enter it in the Kitty app. It works once and expires in %s.</p>
                <p>Never share this code: Kitty will never ask you for it. If you didn't ask for it, you can ignore this email.</p>
                """.formatted(action, shown, expiry);
        send(subject, text, html, user.getEmail());
    }
}
