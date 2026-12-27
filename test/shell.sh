#!/usr/bin/env bash
# Runs the extension in an isolated headless GNOME Shell against a fake
# GNOME Online Accounts and mail services, then reads back the panel. Needs gjs
# and openssl.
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
sed -i -e "s#^const FEED = .*#const FEED = 'http://127.0.0.1:$port/';#" \
    -e "s#^const GRAPH = .*#const GRAPH = 'http://127.0.0.1:$port/graph';#" "$ext/accounts.js"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
    -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
# A mail program for the IMAP accounts, which have no web inbox.
mkdir -p "$tmp/data/applications"
printf '[Desktop Entry]\nType=Application\nName=Fake Mail\nExec=touch %s\nCategories=Network;Email;\nMimeType=x-scheme-handler/mailto;\n' \
    "$tmp/mail-opened" >"$tmp/data/applications/fake-mail.desktop"
printf '[Default Applications]\nx-scheme-handler/mailto=fake-mail.desktop\n' >"$tmp/config/mimeapps.list"
cat >"$tmp/run.sh" <<'INNER'
gsettings set org.gnome.shell enabled-extensions "['$UUID']"
gjs -m "$REPO/test/fake.js" "$PORT" "$CERT" "$KEY" & fake=$!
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
sleep 3
# Records every notification: the message tray itself keeps only a few.
eval_js "(() => { globalThis.titles = []; const add = Main.messageTray.add.bind(Main.messageTray);
  Main.messageTray.add = source => {
    source.connect('notification-added', (_s, n) => globalThis.titles.push(n.title)); add(source); }; })()" >/dev/null
eval_js "Main.panel.statusArea['$UUID']._refresh()" >/dev/null
sleep 3
state=$(eval_js "(() => { const i = Main.panel.statusArea['$UUID'];
  return [i._count.text, ...i.menu._getMenuItems().map(m => m.label?.text ?? ''),
    'notified:' + globalThis.titles.join()].join('|'); })()")
echo "$state"
# The copy item puts the code on the clipboard.
eval_js "(() => { Main.panel.statusArea['$UUID'].menu._getMenuItems()
  .find(m => m.label?.text === '認証コード 246810 をコピー').activate(null);
  imports.gi.St.Clipboard.get_default().get_text(imports.gi.St.ClipboardType.CLIPBOARD,
    (_c, text) => (globalThis.copied = text)); })()" >/dev/null
sleep 1
copied=$(eval_js "'copied:' + globalThis.copied")
eval_js "Main.panel.statusArea['$UUID'].menu._getMenuItems()
  .find(m => m.label?.text === 'メールアプリを開く').activate(null)" >/dev/null
sleep 2
[ -e "$MARK" ] && copied="$copied|mail program opened"
echo "$copied"
state="$state|$copied"
eval_js "Main.extensionManager.disableExtension('$UUID')" >/dev/null
sleep 1
rc=0
for want in '13 !' 'one@example.com　未読 2' 'Subject 1' 'two@example.com　取得できません' 'HTTP 401' \
    'ms@example.com　未読 7' 'Graph 1' '認証コード 246810 をコピー' 'copied:246810' \
    'tls@example.com　未読 2' 'starttls@example.com　未読 2' 'IMAP 件名 1' '認証コード 135790 をコピー' \
    'strict@example.com　取得できません' 'メールアプリを開く' 'mail program opened' 'notified:Subject 2,Graph 2,IMAP 件名 2,IMAP 件名 2'; do
    case "$state" in *"$want"*) ;; *) echo "missing: $want"; rc=1 ;; esac
done
case "$state" in *off@example.com*|*other@example.com*) echo 'unexpected account'; rc=1 ;; esac
if grep -E "topbar-mail|JS ERROR" "$LOG"; then rc=1; fi
exit $rc
INNER
env XDG_DATA_HOME="$tmp/data" XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" \
    XDG_RUNTIME_DIR="$tmp/run" GSETTINGS_BACKEND=keyfile UUID="$uuid" LOG="$tmp/shell.log" \
    REPO="$repo" PORT="$port" CERT="$tmp/cert.pem" KEY="$tmp/key.pem" \
    MARK="$tmp/mail-opened" dbus-run-session -- bash "$tmp/run.sh"
