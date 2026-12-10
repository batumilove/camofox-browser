#!/bin/sh
# Install system packages declared by plugins listed in camofox.config.json.
# Each plugin can have an apt.txt (one package per line) and a post-install.sh.
# Build dependencies only for plugins explicitly named in the validated configuration.
set -eu

cd /app
PLUGINS_DIR="/app/plugins"
PLUGIN_LIST=$(node --input-type=module -e '
  import { readPluginConfig } from "./lib/plugins.js";
  const { list, configs } = readPluginConfig();
  console.log([...new Set([...list, ...configs.keys()])].join(" "));
')

echo "[install-plugin-deps] Plugins:$PLUGIN_LIST"

# Collect apt packages
PKGS=""
for name in $PLUGIN_LIST; do
  f="$PLUGINS_DIR/$name/apt.txt"
  [ -f "$f" ] || continue
  while IFS= read -r line; do
    case "$line" in \#*|"") continue ;; esac
    PKGS="$PKGS $line"
  done < "$f"
done

if [ -n "$PKGS" ]; then
  echo "[install-plugin-deps] Installing:$PKGS"
  apt-get update && apt-get install -y $PKGS && rm -rf /var/lib/apt/lists/*
else
  echo "[install-plugin-deps] No apt dependencies"
fi

# Run post-install hooks
for name in $PLUGIN_LIST; do
  hook="$PLUGINS_DIR/$name/post-install.sh"
  [ -x "$hook" ] || continue
  echo "[install-plugin-deps] Running post-install for $name"
  "$hook"
done
