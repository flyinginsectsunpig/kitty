#!/usr/bin/env bash
# Moves the chart files staged in deploy/pending-v2 onto their counterparts in deploy/charts, inside the "images
# sha-<7>" commit that commit-image-tag.sh has just made, so Argo CD rolls out the new images and charts together.
# Does nothing without staged files, or when a newer code commit has landed (its own run promotes them). Anything
# unexpected fails before the commit is touched, and the job must then not push.
# Used by .github/workflows/images.yml (job deploy-tag), right after commit-image-tag.sh. Needs full history.
# Usage: deploy/k3s/promote-v2.sh <full commit sha>
set -euo pipefail
cd "$(dirname "$0")/../.."

sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "usage: promote-v2.sh <40-hex commit sha>" >&2; exit 2; }
tag="sha-${sha:0:7}"

pending=deploy/pending-v2
files=(
  keycloak/files/theme/kitty/login/cat.ftl
  keycloak/files/theme/kitty/login/resources/img/favicon.ico
  kitty-ledger/templates/deployment.yaml
  kitty-ledger/values.yaml
)

# "<mode> <path>" of everything staged; 100644 is a plain file.
staged=$(git ls-files -s -- "$pending" | sed -E 's/^([0-9]+) [0-9a-f]+ [0-9]+\t/\1 /' | LC_ALL=C sort)
[ -n "$staged" ] || exit 0

latest=$(git log -1 --format=%H --invert-grep --grep='\[skip ci\]')
if [ "$latest" != "$sha" ]; then
  echo "main has moved on to ${latest:-an unknown commit}; not promoting $pending"
  exit 0
fi

wanted=$(printf '%s\n' "${files[@]/#/100644 $pending/}" | LC_ALL=C sort)
if [ "$staged" != "$wanted" ]; then
  printf '%s must hold exactly these files:\n%s\nnot:\n%s\n' "$pending" "$wanted" "$staged" >&2
  exit 1
fi

# Only the tag commit made a moment ago may be amended: one commit on top of main, not pushed yet.
if [ "$(git log -1 --format=%s)" != "chore(deploy): images $tag [skip ci]" ] ||
  [ "$(git rev-parse HEAD^)" != "$(git rev-parse origin/main)" ]; then
  echo "$tag wasn't just committed on top of origin/main; not promoting $pending" >&2
  exit 1
fi
[ -z "$(git status --porcelain)" ] || { echo "the working tree has other changes; not promoting $pending" >&2; exit 1; }

for f in "${files[@]}"; do
  mkdir -p "$(dirname "deploy/charts/$f")"
  git mv -f "$pending/$f" "deploy/charts/$f"
done
git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit -q --amend --no-edit
echo "promoted $pending with $tag"
