#!/usr/bin/env bash
# Runs the extension in an isolated headless GNOME Shell against a fake
# GNOME Online Accounts and mail services, then reads back the panel. Needs gjs
# and openssl, plus GNOME Settings.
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
glib-compile-schemas --strict "$ext/schemas"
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
# The welcome dialog would take the clicks.
gsettings set org.gnome.shell welcome-dialog-last-shown-version 999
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
state=$(eval_js "(() => {
  const i = Main.panel.statusArea['$UUID'], s = i._settings;
  const announce = id => i._announce({path: 'demo', address: 'to', messages: [
    {id, from: 'from', subject: 'private', url: 'https://example.com/'}]});
  announce(1);
  announce(2);
  const checks = ['idle rows:' + i._accounts._getMenuItems().length, 'default:' + titles.length];
  s.set_uint('notification-mode', 1);
  announce(3);
  const n = i._source.notifications[0];
  checks.push('quiet:' + [n.title, n.body, n.urgency, Main.messageTray.queueCount].join(','));
  s.set_uint('notification-detail', 1);
  announce(4);
  checks.push('sender:' + i._source.notifications[0].body);
  s.set_uint('notification-mode', 2);
  s.set_uint('notification-detail', 2);
  announce(5);
  checks.push('banner:' + i._source.notifications[0].urgency);
  s.set_uint('notification-mode', 1);
  s.set_boolean('show-count', false);
  checks.push('hidden:' + i._count.text);
  s.set_boolean('show-count', true);
  const timer = i._timer;
  s.set_int('interval-minutes', 5);
  checks.push('rescheduled:' + (timer !== i._timer));
  titles.length = 0;
  i.menu.open();
  return checks.join('|'); })()")
sleep 3
state="$state|$(eval_js "(() => { const i = Main.panel.statusArea['$UUID'];
  return [i._count.text, ...i.menu._getMenuItems().flatMap(m => m._getMenuItems?.() ?? [m]).map(m => m.label?.text ?? ''),
    'notified:' + globalThis.titles.join()].join('|'); })()")"
echo "$state"
# The copy item puts the code on the clipboard.
eval_js "(() => { Main.panel.statusArea['$UUID'].menu._getMenuItems().flatMap(m => m._getMenuItems?.() ?? [m])
  .find(m => m.label?.text === '認証コード 246810 をコピー').activate(null);
  imports.gi.St.Clipboard.get_default().get_text(imports.gi.St.ClipboardType.CLIPBOARD,
    (_c, text) => (globalThis.copied = text)); })()" >/dev/null
sleep 1
eval_js "Main.panel.statusArea['$UUID'].menu.open()" >/dev/null
sleep 1
copied=$(eval_js "'copied:' + globalThis.copied")
eval_js "Main.panel.statusArea['$UUID'].menu._getMenuItems().flatMap(m => m._getMenuItems?.() ?? [m])
  .find(m => m.label?.text === 'メールアプリを開く').activate(null)" >/dev/null
sleep 2
[ -e "$MARK" ] && copied="$copied|mail program opened"
echo "$copied"
state="$state|$copied"
# Checking now keeps the menu open and shows its progress; other items close it.
click() {
    eval_js "(() => { const {Clutter, GLib} = imports.gi;
      const item = Main.panel.statusArea['$UUID'].menu._getMenuItems().find(m => m.label?.text.startsWith('$1'));
      const [x, y] = item.get_transformed_position(), [w, h] = item.get_transformed_size();
      const now = () => GLib.get_monotonic_time();
      pointer.notify_absolute_motion(now(), x + w / 2, y + h / 2);
      pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
      pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
      return y + h <= global.stage.height ? 'on screen' : 'off screen'; })()"
}
# The barriers of the hot corner hold the pointer back once, so it leaves the
# corner before the menu opens.
eval_js "(() => { const {Clutter, GLib} = imports.gi;
  globalThis.pointer = Clutter.get_default_backend().get_default_seat()
    .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
  for (let i = 0; i < 2; i++) pointer.notify_absolute_motion(GLib.get_monotonic_time(), 300, 300); })()" >/dev/null
sleep 1
eval_js "Main.panel.statusArea['$UUID'].menu.open()" >/dev/null
sleep 2
eval_js "(() => { globalThis.labels = []; const {label} = Main.panel.statusArea['$UUID']._checkItem;
  label.connect('notify::text', () => labels.push(label.text)); })()" >/dev/null
checking=$(click 今すぐ確認)
sleep 3
checking="$checking|$(eval_js "(() => { const i = Main.panel.statusArea['$UUID'];
  return ['clicked:' + labels.join(), 'open:' + i.menu.isOpen, 'focus:' + i._checkItem.has_key_focus(),
    'count after click:' + i._count.text].join('|'); })()")"
checking="$checking|accounts:$(click アカウントを追加・管理)"
sleep 3
checking="$checking|$(eval_js "(() => { const i = Main.panel.statusArea['$UUID'];
  return ['after other item:' + i.menu.isOpen, 'closed rows:' + i._accounts._getMenuItems().length,
    ...global.get_window_actors().map(a => a.meta_window.get_title())].join('|'); })()")"
eval_js "Main.panel.statusArea['$UUID'].menu.open()" >/dev/null
sleep 1
checking="$checking|prefs:$(click 設定)"
sleep 3
checking="$checking|$(eval_js "global.get_window_actors().map(a => a.meta_window.get_title())")"
checking="$checking|$(grep '^last-panel=' "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile")"
echo "$checking"
state="$state|$checking"
eval_js "Main.extensionManager.disableExtension('$UUID')" >/dev/null
sleep 1
rc=0
for want in 'idle rows:0' 'closed rows:0' 'default:0' 'quiet:新着メールがあります,,0,0' 'sender:from' 'banner:1' 'hidden: !' 'rescheduled:true' \
    "last-panel='online-accounts'" 'Topbar Mail' 'closed rows:0|Settings' '13 !' 'on screen' 'clicked:確認中…,今すぐ確認（最終確認 ' 'open:true' 'focus:true' 'count after click:13 !' 'after other item:false' 'one@example.com　未読 2' 'Subject 1' 'two@example.com　取得できません' 'HTTP 401' \
    'ms@example.com　未読 7' 'Graph 1' '認証コード 246810 をコピー' 'copied:246810' \
    'tls@example.com　未読 2' 'starttls@example.com　未読 2' 'IMAP 件名 1' '認証コード 135790 をコピー' \
    'strict@example.com　取得できません' 'メールアプリを開く' 'mail program opened' 'notified:Subject 2,Graph 2,IMAP 件名 2,IMAP 件名 2'; do
    case "$state" in *"$want"*) ;; *) echo "missing: $want"; rc=1 ;; esac
done
case "$checking" in *'off screen'*) echo 'action off screen'; rc=1 ;; esac
case "$state" in *off@example.com*|*other@example.com*) echo 'unexpected account'; rc=1 ;; esac
if grep -B3 -E "topbar-mail|JS ERROR" "$LOG"; then rc=1; fi
exit $rc
INNER
env XDG_CURRENT_DESKTOP=GNOME LC_ALL=C.UTF-8 XDG_DATA_HOME="$tmp/data" XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" \
    XDG_RUNTIME_DIR="$tmp/run" GSETTINGS_BACKEND=keyfile UUID="$uuid" LOG="$tmp/shell.log" \
    REPO="$repo" PORT="$port" CERT="$tmp/cert.pem" KEY="$tmp/key.pem" \
    MARK="$tmp/mail-opened" dbus-run-session -- bash "$tmp/run.sh"
