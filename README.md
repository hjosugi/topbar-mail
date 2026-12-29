# topbar-mail

GNOME の上部バーでメールの未読を確認する拡張です。「設定 → オンラインアカウント」に追加した
次のアカウントをすべて読みます。拡張側の設定はありません。

| 追加するアカウント | 読み方 | 選んだメールの開き先 |
|---|---|---|
| Google (Gmail、Google Workspace) | Atom フィード | ブラウザの Gmail |
| Microsoft 365 | Microsoft Graph | ブラウザの Outlook |
| IMAP と SMTP | IMAP (受信トレイを読み取り専用で開く) | 既定のメールアプリ |

- 上部バーに全アカウントの未読数 (999 を超えると「999+」。メニューには実数を表示)
- クリックするとアカウントごとに新しい順で 5 件
- 件名や本文の冒頭に認証コードがあるメールには「認証コード 123456 をコピー」を表示
- 新着はデスクトップ通知
- 60 秒ごと、またはメニューを開いたときに確認。「今すぐ確認」はメニューを開いたまま取り直し、最終確認の時刻を表示

対応は GNOME 48〜51 です。IMAP のメールは、分類が「メール」のアプリ (Thunderbird、Geary、
Evolution など) があるときだけ開けます。

## 入れ方

```sh
git clone https://github.com/hjosugi/topbar-mail && cd topbar-mail
make install
```

一度ログアウトして入り直し、次を実行します。

```sh
gnome-extensions enable topbar-mail@hjosugi.github.io
```

「設定 → オンラインアカウント」でアカウントを追加し、「メール」を有効にします。

## 仕組み

GNOME Online Accounts が持つ OAuth トークン (Google、Microsoft 365) かパスワード (IMAP) を
取得のたびに受け取り、次の接続先だけを読みます。

- Google: `https://mail.google.com/mail/feed/atom`
- Microsoft 365: `https://graph.microsoft.com/v1.0/me/mailFolders/inbox`
- IMAP: アカウントに設定したサーバー。オンラインアカウントと同じく暗号化なしでは接続しません

メールの既読状態は変えません。トークン、パスワード、本文はファイルに保存しません。IMAP の新しい
未読は本文の先頭 64 KB まで取得し、認証コードを探すためにメモリーにだけ置きます。

## 確認

```sh
make test      # 解析、認証コードの判定、IMAP のやりとり
test/shell.sh  # ヘッドレスの GNOME Shell と偽のアカウントで表示、通知、コピー (gjs と openssl が必要)
test/dovecot.sh # 本物の IMAP サーバー (Dovecot) とオンラインアカウントのデーモンで IMAP を確認
make check     # このセッションの実アカウントを読み、件数だけを表示 (gjs が必要)
```

NixOS では gjs に libsoup の typelib の場所を渡します。

```sh
export GI_TYPELIB_PATH="$(nix build --no-link --print-out-paths nixpkgs#libsoup_3.out)/lib/girepository-1.0:$GI_TYPELIB_PATH"
nix shell nixpkgs#gjs nixpkgs#openssl -c make check
```

`test/dovecot.sh` は一時フォルダと専用の D-Bus の中で動き、ふだんのアカウントには触れません。NixOS では
libsecret の typelib と goa-daemon の場所も渡します。

```sh
export GI_TYPELIB_PATH="$(nix build --no-link --print-out-paths nixpkgs#libsecret.out)/lib/girepository-1.0:$GI_TYPELIB_PATH"
export GOA_DAEMON="$(nix build --no-link --print-out-paths nixpkgs#gnome-online-accounts.out)/libexec/goa-daemon"
nix shell nixpkgs#{gjs,openssl,dovecot,gnome-keyring} -c test/dovecot.sh
```

## ライセンス

MIT
