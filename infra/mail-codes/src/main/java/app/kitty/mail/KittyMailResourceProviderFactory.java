package app.kitty.mail;

import org.keycloak.Config;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.services.resource.RealmResourceProvider;
import org.keycloak.services.resource.RealmResourceProviderFactory;

/** Serves KittyMailResourceProvider at /realms/{realm}/kitty-mail (it answers only for realm kitty). */
public class KittyMailResourceProviderFactory implements RealmResourceProviderFactory {
    public static final String ID = "kitty-mail";

    @Override
    public RealmResourceProvider create(KeycloakSession session) {
        return new KittyMailResourceProvider(session);
    }

    @Override
    public void init(Config.Scope config) {
    }

    @Override
    public void postInit(KeycloakSessionFactory factory) {
    }

    @Override
    public void close() {
    }

    @Override
    public String getId() {
        return ID;
    }
}
