package app.kitty.mail;

import org.keycloak.email.EmailTemplateProvider;
import org.keycloak.email.freemarker.FreeMarkerEmailTemplateProviderFactory;
import org.keycloak.models.KeycloakSession;

/** Takes over Keycloak's own "freemarker" email templates (same id, higher order), still delegating to them for everything else. */
public class KittyMailTemplateProviderFactory extends FreeMarkerEmailTemplateProviderFactory {

    @Override
    public EmailTemplateProvider create(KeycloakSession session) {
        return new KittyMailTemplateProvider(session);
    }

    @Override
    public int order() {
        return 100;
    }
}
