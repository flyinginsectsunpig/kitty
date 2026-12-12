# Kitty's look for the sign-in pages

Keycloak serves sign-in, create account, forgot password, email checks and passkeys. This theme gives all of them Kitty's
look. Keycloak loads it for every realm through `KC_SPI_THEME__DEFAULT=kitty`, set in the Helm chart, Compose and Aspire.
Design: [the spec](../../docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md).

- `kitty/login/` is the theme. It builds on Keycloak's `keycloak.v2`: `messages/` holds Kitty's words, `resources/` the
  styles, the cat's script, the fonts and the tab icon.
- `kitty/login/cat.ftl` is generated. Change the cat in `docs/design/mascot/` and run `export_svg.py` there.
- `kitty/{account,admin,email,welcome}/` only point at Keycloak's own pages. Without them those pages return 500.

## After an edit

```bash
infra/keycloak-theme/sync.sh   # new ?v= fingerprints, and the chart's copy (Helm can't read files outside a chart)
uv run --no-project --with pytest --with pyyaml pytest deploy/tests/test_keycloak_theme.py -q
```

To see a change locally, recreate Keycloak's container. A restart isn't enough: Keycloak keeps compressed copies of the
styles inside the container. For the e2e stack, `docker rm -f kitty-e2e-keycloak-1` and run `deploy/compose/e2e-up.sh`
again. On the server a changed theme starts a new pod by itself.

## After a Keycloak upgrade

Three templates are edited copies of Keycloak 26.6.4's: `template.ftl`, `login-reset-password.ftl` and
`login-update-password.ftl`. The first lines of each say what Kitty changed. Compare them with the new version and bring
over anything new, above all changes to scripts and form fields:

```bash
docker create --name kc quay.io/keycloak/keycloak:<version>
docker cp kc:/opt/keycloak/lib/lib/main/org.keycloak.keycloak-themes-<version>.jar themes.jar && docker rm kc
unzip themes.jar 'theme/keycloak.v2/login/*'
diff theme/keycloak.v2/login/template.ftl infra/keycloak-theme/kitty/login/template.ftl
```

## Turning it off

Remove `KC_SPI_THEME__DEFAULT` from `deploy/charts/keycloak/templates/deployment.yaml` and merge. Keycloak's own pages come
back when its pod restarts, and nobody's account is affected.

## Fonts

Plus Jakarta Sans (SIL Open Font License, `kitty/login/resources/fonts/OFL.txt`), cut down to Latin letters and currency
signs from the files the app uses:

```bash
for w in Regular SemiBold Bold; do uv run --no-project --with fonttools --with brotli pyftsubset \
  "apps/mobile/assets/fonts/PlusJakartaSans-$w.ttf" --unicodes="U+0000-024F,U+2000-206F,U+20A0-20BF,U+2122" \
  --layout-features='*' --flavor=woff2 --output-file="infra/keycloak-theme/kitty/login/resources/fonts/PlusJakartaSans-$w.woff2"; done
```
