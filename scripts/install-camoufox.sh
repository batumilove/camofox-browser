#!/bin/sh
set -eu
arch=$1
digest=$2
cache=/home/node/.cache/camoufox
name="camoufox-${CAMOUFOX_VERSION}-${CAMOUFOX_RELEASE}-lin.${arch}.zip"
sh /tmp/fetch-verified.sh "https://github.com/daijro/camoufox/releases/download/v${CAMOUFOX_VERSION}-${CAMOUFOX_RELEASE}/${name}" "$digest" /tmp/camoufox.zip
mkdir -p "$cache"
unzip -q /tmp/camoufox.zip -d "$cache"
chmod -R a+rX "$cache"
test -x "$cache/camoufox-bin"
test -s "$cache/properties.json"
test -d "$cache/fontconfig"
printf '{"version":"%s","release":"%s"}\n' "$CAMOUFOX_VERSION" "$CAMOUFOX_RELEASE" > "$cache/version.json"
rm /tmp/camoufox.zip
