#!/usr/bin/env bash
# Stream the release images to the VPS without a registry (decision D1A).
#
#   infra/production/bin/transfer-release.sh <sha> <ssh-destination> [ssh options...]
#
# Example: transfer-release.sh <sha> deploy@host -p 22022 -i ~/.ssh/key
# The remote account must be able to run `docker load`.
set -Eeuo pipefail

sha="${1:?usage: transfer-release.sh <sha> <ssh-destination> [ssh options...]}"
destination="${2:?missing ssh destination}"
shift 2
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "expected a full Git SHA" >&2; exit 1; }

images=("agendoxa-api:$sha" "agendoxa-web:$sha")
for image in "${images[@]}"; do
  revision="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")"
  [[ "$revision" == "$sha" ]] || { echo "$image is not labelled with $sha" >&2; exit 1; }
done

docker save "${images[@]}" | gzip -1 | ssh "$@" "$destination" 'gunzip | docker load'

ssh "$@" "$destination" "docker image inspect --format '{{.RepoTags}} {{index .Config.Labels \"org.opencontainers.image.revision\"}}' ${images[*]}"
