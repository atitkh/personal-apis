#!/bin/sh
# Builds admin-ui (committed HEAD) in a throwaway node:20 container and copies it into routes/admin/dist-next.
# Nothing is installed into the repo. Restart the hub afterwards: docker restart personal-hub
set -eu
cd "$(dirname "$0")/.."
# Limits (3 GB, 2 CPUs, low priority) keep a runaway build from freezing the host (it hard-reset twice on 2026-12-13).
SRC=$(mktemp -d /tmp/dep-src.XXXXXX); OUT=$(mktemp -d /tmp/dep-out.XXXXXX)
trap 'docker run --rm -u 0 -v /tmp:/t node:20 rm -rf "/t/$(basename "$SRC")" "/t/$(basename "$OUT")"' EXIT
git archive HEAD admin-ui | tar xf - -C "$SRC"
nice -n 15 docker run --rm -u 0 --memory=3g --memory-swap=3g --cpus=2 -v "$SRC/admin-ui":/src:ro -v "$OUT":/out node:20 sh -ec 'mkdir -p /w/admin-ui /w/routes/admin; cp -r /src/. /w/admin-ui/; cd /w/admin-ui; npm ci --no-audit --no-fund >/dev/null; npx tsc --noEmit; npx vite build >/dev/null; cp -r /w/routes/admin/dist-next/. /out/'
test -f "$OUT/index.html"
mkdir -p routes/admin/dist-next
docker run --rm -u 0 -v "$OUT":/out:ro -v "$PWD/routes/admin/dist-next":/dst node:20 sh -c "rm -rf /dst/* && cp -r /out/. /dst/ && chown -R $(stat -c %u:%g package.json) /dst"
echo ui-deployed
