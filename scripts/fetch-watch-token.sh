#!/usr/bin/env bash
# Fetches the TV service's token for the watch app to be built with.
# Run it once, and again if the token changes; then rebuild and reinstall.
set -euo pipefail

target="$(cd "$(dirname "$0")/.." && pwd)/TVRemote/Resources/watchOS/Watch.local.xcconfig"
git -C "$(dirname "$target")" check-ignore -q "$target" || {
    echo "Refusing: git does not ignore $target, and this repository is public." >&2
    exit 1
}

token="$(aws ssm get-parameter --name /tv-remote/api-token --with-decryption \
    --query Parameter.Value --output text --region eu-west-2 --profile nakom.is-admin)"
[[ "$token" =~ ^[0-9a-f]{64}$ ]] || { echo "The token in SSM is not 64 hex characters." >&2; exit 1; }

(umask 077 && printf 'TV_SERVICE_TOKEN = %s\n' "$token" > "$target")
echo "Wrote $target"
