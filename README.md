# topbar-mail

GNOME の上部バーで Gmail の未読を確認する拡張です。「設定 → オンラインアカウント」に追加した
Google アカウントをすべて読みます。アプリパスワードの設定は要りません。

- 上部バーに全アカウントの未読数
- クリックするとアカウントごとに新しい順で 5 件。選ぶとブラウザで開く
- 新着はデスクトップ通知
- 60 秒ごと、またはメニューを開いたときに確認

対応は GNOME 48〜51、Gmail (Google Workspace を含む) のみです。

## 入れ方

```sh
git clone https://github.com/hjosugi/topbar-mail && cd topbar-mail
make install
```

一度ログアウトして入り直し、次を実行します。

```sh
gnome-extensions enable topbar-mail@hjosugi.github.io
```

「設定 → オンラインアカウント → Google」でアカウントを追加し、「メール」を有効にします。

## 仕組み

GNOME Online Accounts が持つ OAuth トークンで Gmail の Atom フィード
(`https://mail.google.com/mail/feed/atom`) を読みます。トークンと本文は保存しません。

## 確認

```sh
make test      # フィードの解析
test/shell.sh  # ヘッドレスの GNOME Shell と偽のアカウントで表示と通知 (gjs が必要)
```

## ライセンス

MIT
