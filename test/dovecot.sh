#!/usr/bin/env bash
# Checks the IMAP side against real software: a local Dovecot, and the GNOME
# Online Accounts daemon with a keyring of its own. Everything listens on
# localhost or a private bus and lives in a temporary directory. Needs dovecot,
# gjs, openssl, gnome-keyring, iconv and GOA_DAEMON (path of goa-daemon).
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
here=$(cd "$(dirname "$0")" && pwd)
: "${GOA_DAEMON:=$(ls /usr/libexec/goa-daemon /usr/lib/goa-daemon 2>/dev/null | head -1)}"
port=${PORT:-18953}
tmp=$(mktemp -d)
trap 'doveadm -c "$tmp/dovecot.conf" stop 2>/dev/null || true; sleep 0.3; rm -rf "$tmp"' EXIT
mkdir -p "$tmp"/{run,state,config/goa-1.0,data,cache,home,xdg}
chmod 700 "$tmp/xdg"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
    -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null

# Mail. Names in cur/ carry the flags: S is read, T is deleted.
b64() { base64 -w0; }
box() { mkdir -p "$tmp/mail/$1"/{cur,new,tmp}; }
mail() { # user, place, number, headers; body on stdin
    { printf 'From: =?UTF-8?B?%s?= <sender@example.com>\r\n%b\r\n\r\n' "$(printf '送信者' | b64)" "$4"; cat; } \
        >"$tmp/mail/$1/$2/17667360$3.M$3.localhost${5:-}"
}
text='Content-Type: text/plain; charset=utf-8'
box reader; box big
printf 'read' | mail reader cur 01 "Subject: READ\r\n$text" ':2,S'
printf 'deleted' | mail reader cur 02 "Subject: DELETED\r\n$text" ':2,T'
printf 'old' | mail reader new 03 "Subject: too old for the list\r\n$text"
printf 'x' | mail reader new 04 "X-None: 1\r\n$text"
{ printf 'Your verification code is 135790\r\n'; head -c 3000000 /dev/zero | tr '\0' 'a' | fold -w 76; } |
    mail reader new 05 "Subject: long body\r\n$text"
printf '%s' '確認コード: 482913' | iconv -t ISO-2022-JP |
    mail reader new 06 "Subject: =?ISO-2022-JP?B?$(printf '日本語の件名' | iconv -t ISO-2022-JP | b64)?=\r\nContent-Type: text/plain; charset=ISO-2022-JP"
printf -- '--b\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n%s\r\n--b--\r\n' \
    "$(printf '<style>p{color:#123456}</style><p>認証コード</p><b>770 246</b>' | b64)" |
    mail reader new 07 "Subject: =?UTF-8?Q?HTML_=E3=81=AE=E3=83=A1=E3=83=BC=E3=83=AB?=\r\nContent-Type: multipart/alternative; boundary=\"b\""
printf '' | mail reader new 08 "Subject: empty \"quoted\" {5}\r\n$text"
for i in $(seq 1000 5999); do printf 'Subject: big %s\r\n\r\nhi\r\n' "$i" >"$tmp/mail/big/new/1766736$i.M$i.localhost"; done

cat >"$tmp/passwd" <<EOF
reader:{PLAIN}se"cr\\et 1
big:{PLAIN}plain
EOF
me=$(id -un) group=$(id -gn)
cat >"$tmp/dovecot.conf" <<EOF
dovecot_config_version = 2.4.0
dovecot_storage_version = 2.4.0
base_dir = $tmp/run
state_dir = $tmp/state
log_path = $tmp/dovecot.log
listen = 127.0.0.1
protocols = imap
default_internal_user = $me
default_internal_group = $group
default_login_user = $me
mail_driver = maildir
mail_path = $tmp/mail/%{user}
mail_uid = $(id -u)
mail_gid = $(id -g)
first_valid_uid = $(id -u)
first_valid_gid = $(id -g)
ssl = required
ssl_server_cert_file = $tmp/cert.pem
ssl_server_key_file = $tmp/key.pem
passdb passwd-file {
  passwd_file_path = $tmp/passwd
}
userdb static {
  fields {
    uid = $(id -u)
    gid = $(id -g)
    home = $tmp/home/%{user}
  }
}
service anvil {
  chroot =
}
service imap-login {
  chroot =
  inet_listener imap {
    port = $((port + 2))
  }
  inet_listener imaps {
    port = $((port + 1))
    ssl = yes
  }
}
EOF
dovecot -c "$tmp/dovecot.conf"

# Accounts as Settings writes them: name, user, STARTTLS, accept any certificate.
: >"$tmp/config/goa-1.0/accounts.conf"
account() {
    local ssl=true offset=1
    if [ "$3" = true ]; then ssl=false offset=2; fi
    cat >>"$tmp/config/goa-1.0/accounts.conf" <<EOF
[Account account_$1]
Provider=imap_smtp
Identity=$1@example.com
PresentationIdentity=$1@example.com
Enabled=true
EmailAddress=$1@example.com
Name=Test
ImapHost=localhost:$((port + offset))
ImapUserName=$2
ImapUseSsl=$ssl
ImapUseTls=$3
ImapAcceptSslErrors=$4
SmtpHost=localhost
SmtpUseAuth=false

EOF
}
account ssl reader false true
account starttls reader true true
account big big false true
account wrong reader false true
account strict reader false false

export HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/config" XDG_DATA_HOME="$tmp/data" XDG_CACHE_HOME="$tmp/cache" \
    XDG_RUNTIME_DIR="$tmp/xdg" GOA_DAEMON MAILDIR="$tmp/mail/reader/new" CLIENT="$here/dovecot.js"
unset DISPLAY WAYLAND_DISPLAY GNOME_KEYRING_CONTROL
cp -r "$repo/extension" "$tmp/extension"
rc=0
EXTENSION="$tmp/extension" dbus-run-session -- bash -c '
    printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
    gjs -m "$CLIENT" passwords || exit 1
    "$GOA_DAEMON" --replace >"$HOME/goa.log" 2>&1 & goa=$!
    sleep 2
    gjs -m "$CLIENT" check; rc=$?
    [ $rc = 0 ] || tail -5 "$HOME/goa.log"
    kill $goa; exit $rc' || rc=1
# The checks must not have marked anything as read: Dovecot moves nothing to cur with S.
if ls "$tmp/mail/reader/cur" | grep -v '^176673600[12]\.' | grep ':2,.*S'; then echo 'FAIL mail was marked as read'; rc=1; fi
if [ $rc != 0 ]; then grep -iE 'error|fatal|warn' "$tmp/dovecot.log" | tail; fi
exit $rc
