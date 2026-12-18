package app.kitty.mail;

import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.FormParam;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.Provider;
import java.util.Map;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.services.resource.RealmResourceProvider;

/**
 * POST /realms/kitty/kitty-mail: trades a purpose, email and one-time code for the action link it stands for, once.
 * Every refusal looks the same, so it never says whether an account, email or code exists; nothing is logged.
 */
@Provider
public class KittyMailResourceProvider implements RealmResourceProvider {
    private final KeycloakSession session;

    public KittyMailResourceProvider(KeycloakSession session) {
        this.session = session;
    }

    @Override
    public Object getResource() {
        return this;
    }

    @Override
    public void close() {
    }

    @POST
    @Consumes(MediaType.APPLICATION_FORM_URLENCODED)
    @Produces(MediaType.TEXT_PLAIN)
    public Response redeem(@FormParam("purpose") String purpose, @FormParam("email") String email, @FormParam("code") String code) {
        RealmModel realm = session.getContext().getRealm();
        if (realm == null || !MailCodes.REALM.equals(realm.getName())) return noStore(Response.status(Response.Status.NOT_FOUND));
        String normalizedEmail = MailCodes.normalizeEmail(email);
        String normalizedCode = MailCodes.normalizeCode(code);
        if (!MailCodes.isPurpose(purpose) || normalizedEmail == null || normalizedCode == null) return refused();
        Map<String, String> stored = session.singleUseObjects().remove(MailCodes.key(realm.getId(), purpose, normalizedEmail, normalizedCode));
        String link = stored == null ? null : stored.get(MailCodes.NOTE_LINK);
        if (link == null || !purpose.equals(stored.get(MailCodes.NOTE_PURPOSE))) return refused();
        return noStore(Response.ok(link, MediaType.TEXT_PLAIN_TYPE));
    }

    private static Response refused() {
        return noStore(Response.status(Response.Status.BAD_REQUEST).entity("That code didn't work.").type(MediaType.TEXT_PLAIN_TYPE));
    }

    private static Response noStore(Response.ResponseBuilder response) {
        return response.header("Cache-Control", "no-store").header("Pragma", "no-cache").build();
    }
}
