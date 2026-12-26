#!/usr/bin/env bash
# The ready image of the team server (docker-compose.team.yml): the release target of the Dockerfile with the OCI
# labels. One road for the three places that build it: the check on every pull request (ci.yml, docker), the build of
# the release wheels (release.yml, build) and the release tag, the only place that pushes (release.yml, publish-image).
#
#   tools/server_image.sh IMAGE VERSION [--push] [-- docker build arguments...]
#
# linux/amd64 only (docs/team-server.md). The labels name the repository from GITHUB_REPOSITORY, nothing else.
set -euo pipefail
image=${1:?image}
version=${2:?version}
shift 2
push=""
if [ "${1:-}" = "--push" ]; then push=1; shift; fi
if [ "${1:-}" = "--" ]; then shift; fi
docker build --platform linux/amd64 --target release \
  --label "org.opencontainers.image.title=amemo" \
  --label "org.opencontainers.image.source=${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:?GITHUB_REPOSITORY}" \
  --label "org.opencontainers.image.version=$version" \
  --label "org.opencontainers.image.licenses=AGPL-3.0-only" \
  "$@" -t "$image" .
docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$image" | grep -Fx "$version"
if [ -n "$push" ]; then
  docker push "$image"
fi
