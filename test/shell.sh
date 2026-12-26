#!/usr/bin/env bash
# Runs the extension in an isolated headless GNOME Shell against a fake
# GNOME Online Accounts and feed, then reads back the panel. Needs gjs.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
# xdg-document-portal may leave its FUSE mount in the runtime directory.
trap 'fusermount3 -u "$tmp/run/doc" 2>/dev/null || true; rm -rf "$tmp"' EXIT
uuid=topbar-mail@hjosugi.github.io
port=${PORT:-18943}
ext="$tmp/data/gnome-shell/extensions/$uuid"
mkdir -p "${ext%/*}" "$tmp/config" "$tmp/cache" "$tmp/run"
chmod 700 "$tmp/run"
cp -r "$repo/extension" "$ext"
sed -i "s#^const FEED = .*#const FEED = 'http://127.0.0.1:$port/';#" "$ext/extension.js"
cat >"$tmp/run.sh" <<'INNER'
gsettings set org.gnome.shell enabled-extensions "['$UUID']"
gjs -m "$REPO/test/fake.js" "$PORT" & fake=$!
sleep 1
gnome-shell --headless --wayland --unsafe-mode --virtual-monitor 1280x720 >"$LOG" 2>&1 & shell=$!
trap 'kill $shell $fake 2>/dev/null; wait' EXIT
eval_js() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "$1"
}
for _ in $(seq 30); do
    sleep 1
    gnome-extensions info "$UUID" 2>/dev/null | grep -q "State: ACTIVE" && break
done
sleep 2
eval_js "Main.panel.statusArea['$UUID']._refresh()" >/dev/null
sleep 2
state=$(eval_js "(() => { const i = Main.panel.statusArea['$UUID'];
  return [i._count.text, ...i.menu._getMenuItems().map(m => m.label?.text ?? ''),
    'notified:' + (i._source?.notifications.map(n => n.title).join() ?? '')].join('|'); })()")
echo "$state"
eval_js "Main.extensionManager.disableExtension('$UUID')" >/dev/null
sleep 1
rc=0
for want in '2 !' 'one@example.com　未読 2' 'Subject 1' 'two@example.com　取得できません' 'HTTP 401' 'notified:Subject 2'; do
    case "$state" in *"$want"*) ;; *) echo "missing: $want"; rc=1 ;; esac
done
case "$state" in *off@example.com*|*other@example.com*) echo 'unexpected account'; rc=1 ;; esac
if grep -E "topbar-mail|JS ERROR" "$LOG"; then rc=1; fi
exit $rc
INNER
env XDG_DATA_HOME="$tmp/data" XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" \
    XDG_RUNTIME_DIR="$tmp/run" GSETTINGS_BACKEND=keyfile UUID="$uuid" LOG="$tmp/shell.log" \
    REPO="$repo" PORT="$port" dbus-run-session -- bash "$tmp/run.sh"
