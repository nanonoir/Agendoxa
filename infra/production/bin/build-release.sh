#!/usr/bin/env bash
# Build the production images for one exact commit on the operator machine
# (decision D1A: never build on the VPS).
#
#   infra/production/bin/build-release.sh <git-ref>
#
# The build context is a clean `git archive` of the commit, so uncommitted or
# ignored local files can never reach an image. Images are tagged
# agendoxa-api:<sha> and agendoxa-web:<sha> and labelled with the same SHA.
set -Eeuo pipefail

ref="${1:?usage: build-release.sh <git-ref>}"
repo_root="$(git rev-parse --show-toplevel)"
sha="$(git -C "$repo_root" rev-parse --verify "${ref}^{commit}")"

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
git -C "$repo_root" archive --format=tar "$sha" | tar -x -C "$workdir"

for target in api web; do
  echo "Building agendoxa-${target}:${sha}" >&2
  docker build \
    --file "$workdir/infra/production/Dockerfile" \
    --target "$target" \
    --build-arg "GIT_SHA=$sha" \
    --platform linux/amd64 \
    --provenance=false \
    --tag "agendoxa-${target}:${sha}" \
    "$workdir"
done

for target in api web; do
  printf 'agendoxa-%s:%s %s\n' "$target" "$sha" \
    "$(docker image inspect --format '{{.Id}}' "agendoxa-${target}:${sha}")"
done
