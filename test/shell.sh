#!/usr/bin/env bash
# Loads the extension in an isolated headless GNOME Shell and checks it is active.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
uuid=topbar-mail@hjosugi.github.io
mkdir -p "$tmp/data/gnome-shell/extensions" "$tmp/config" "$tmp/cache" "$tmp/run"
chmod 700 "$tmp/run"
cp -r "$repo/extension" "$tmp/data/gnome-shell/extensions/$uuid"
env XDG_DATA_HOME="$tmp/data" XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" \
    XDG_RUNTIME_DIR="$tmp/run" GSETTINGS_BACKEND=keyfile UUID="$uuid" LOG="$tmp/shell.log" \
    dbus-run-session -- bash -c '
        gsettings set org.gnome.shell enabled-extensions "[\"$UUID\"]"
        gnome-shell --headless --wayland --virtual-monitor 1280x720 >"$LOG" 2>&1 &
        shell=$!
        for _ in $(seq 30); do
            sleep 1
            gnome-extensions info "$UUID" 2>/dev/null | grep -q "State: ACTIVE" && break
        done
        sleep 3
        gnome-extensions info "$UUID"; rc=0
        gnome-extensions info "$UUID" | grep -q "State: ACTIVE" || rc=1
        grep -iE "topbar-mail|JS ERROR" "$LOG" && rc=1
        kill $shell; wait $shell
        exit $rc'
