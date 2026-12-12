#!/usr/bin/env bash
# Run after editing the theme: updates the ?v= fingerprints in theme.properties and copies the theme into the Helm chart
# (Helm can't read files outside its chart). deploy/tests/test_keycloak_theme.py checks both.
set -euo pipefail
cd "$(dirname "$0")"
props=kitty/login/theme.properties
for file in css/kitty.css js/kitty.js; do
  [ -f "kitty/login/resources/$file" ] || continue
  hash=$(sha256sum "kitty/login/resources/$file" | cut -c1-8)
  sed -i "s#$file?v=[0-9a-f]*#$file?v=$hash#" "$props"
done
chart=../../deploy/charts/keycloak/files/theme
rm -rf "$chart/kitty"
cp -r kitty "$chart/"
