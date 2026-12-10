#!/bin/sh
# Fetch a pinned archive, publishing it only after a successful checksum check.
set -eu
url=$1
digest=$2
dest=$3
case "$digest" in ''|*[!0-9a-fA-F]*) echo "Expected a SHA-256 digest" >&2; exit 1 ;; esac
[ "${#digest}" -eq 64 ] || { echo "Expected a 64-character SHA-256 digest" >&2; exit 1; }
verify() {
  if command -v sha256sum >/dev/null; then
    printf '%s  %s\n' "$digest" "$1" | sha256sum -c -
  else
    printf '%s  %s\n' "$digest" "$1" | shasum -a 256 -c -
  fi
}
if [ -f "$dest" ] && verify "$dest"; then exit 0; fi
tmp=$(mktemp "$dest.XXXXXX")
trap 'rm -f "$tmp"' EXIT
curl -fsSL --proto '=https' --proto-redir '=https' "$url" -o "$tmp"
verify "$tmp"
mv "$tmp" "$dest"
