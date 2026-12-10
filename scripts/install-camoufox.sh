#!/bin/sh
set -eu
arch=$1
digest=$2
cache=${3:-/home/node/.cache/camoufox}
script_dir=$(dirname "$0")
download_dir=$(mktemp -d)
trap 'rm -rf "$download_dir"' EXIT
name="camoufox-${CAMOUFOX_VERSION}-${CAMOUFOX_RELEASE}-lin.${arch}.zip"
archive="$download_dir/camoufox.zip"
sh "$script_dir/fetch-verified.sh" "https://github.com/daijro/camoufox/releases/download/v${CAMOUFOX_VERSION}-${CAMOUFOX_RELEASE}/${name}" "$digest" "$archive"
mkdir -p "$cache"
unzip -oq "$archive" -d "$cache"
chmod -R a+rX "$cache"
test -x "$cache/camoufox-bin"
test -s "$cache/properties.json"
test -d "$cache/fontconfig"
printf '{"version":"%s","release":"%s"}\n' "$CAMOUFOX_VERSION" "$CAMOUFOX_RELEASE" > "$cache/version.json"
