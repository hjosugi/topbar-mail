import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {MailClient} from './accounts.js';
import {badge} from './badge.js';
import {findCode} from './code.js';

const INTERVAL_SECONDS = 60;
const PER_ACCOUNT = 5;

function open(url) {
    Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1));
}

// The default for mailto can be a web browser, which would not show an IMAP inbox.
function mailProgram() {
    const type = 'x-scheme-handler/mailto';
    return [Gio.AppInfo.get_default_for_type(type, false), ...Gio.AppInfo.get_recommended_for_type(type)]
        .find(app => app?.get_categories?.()?.split(';').includes('Email'));
}

function when(iso) {
    const date = GLib.DateTime.new_from_iso8601(iso, null)?.to_local();
    if (!date)
        return '';
    const today = GLib.DateTime.new_now_local().format('%F') === date.format('%F');
    return date.format(today ? '%H:%M' : '%-m/%-d');
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Topbar Mail');
        const box = new St.BoxLayout();
        box.add_child(new St.Icon({icon_name: 'mail-unread-symbolic', style_class: 'system-status-icon'}));
        this._count = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._count);
        this.add_child(box);

        this._cancellable = new Gio.Cancellable();
        this._client = new MailClient();
        this._seen = new Map(); // account path -> {ids, top}
        this._source = null;
        this._busy = false;
        this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this._refresh();
        });
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, INTERVAL_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._render([]);
        this._refresh();
    }

    async _refresh() {
        if (this._busy)
            return;
        this._busy = true;
        const cancellable = this._cancellable;
        try {
            const accounts = await this._client.accounts(cancellable);
            const results = await Promise.all(accounts.map(async account => {
                try {
                    return {...account, ...await this._client.check(account, cancellable)};
                } catch (error) {
                    return {...account, error: error.message};
                }
            }));
            if (cancellable.is_cancelled())
                return;
            results.forEach(result => this._announce(result));
            this._render(results);
        } catch (error) {
            if (!cancellable.is_cancelled())
                logError(error, 'topbar-mail');
        } finally {
            this._busy = false;
        }
    }

    // Mail already unread at the first successful check is not announced, nor
    // is older mail that enters the list when a newer one is read (`order`
    // grows with time; the Gmail feed has none).
    _announce({path, address, messages}) {
        if (!messages)
            return;
        const seen = this._seen.get(path);
        this._seen.set(path, {
            ids: new Set(messages.map(m => m.id)),
            top: Math.max(seen?.top ?? 0, ...messages.map(m => m.order ?? 0)),
        });
        if (!seen)
            return;
        for (const mail of messages.filter(m => !seen.ids.has(m.id) && !(m.order < seen.top)).reverse()) {
            if (!this._source) {
                this._source = new MessageTray.Source({title: 'メール', iconName: 'mail-unread-symbolic'});
                this._source.connect('destroy', () => (this._source = null));
                Main.messageTray.add(this._source);
            }
            const notification = new MessageTray.Notification({
                source: this._source,
                title: mail.subject || '(件名なし)',
                body: `${mail.from} → ${address}`,
            });
            const activate = this._opener(mail.url);
            if (activate)
                notification.connect('activated', activate);
            this._source.addNotification(notification);
        }
    }

    // Opens a web address, or the mail program for accounts without one (IMAP).
    // Returns null when there is nothing to open.
    _opener(url) {
        if (url)
            return () => open(url);
        const app = mailProgram();
        return app ? () => app.launch([], global.create_app_launch_context(0, -1)) : null;
    }

    _render(results) {
        const total = results.reduce((sum, r) => sum + (r.count ?? 0), 0);
        const failed = results.some(r => r.error);
        this._count.text = badge(total, failed);
        this.menu.removeAll();

        for (const {address, count, messages, inbox, error} of results) {
            const header = error ? `${address}　取得できません` : `${address}　未読 ${count}`;
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(header));
            if (error)
                this._item(error, () => this._openAccounts());
            for (const mail of messages?.slice(0, PER_ACCOUNT) ?? []) {
                this._item(`${when(mail.date)}　${mail.from}\n${mail.subject || '(件名なし)'}`,
                    this._opener(mail.url));
                const code = findCode(mail.subject, mail.summary);
                if (code) {
                    this._item(`認証コード ${code} をコピー`, () =>
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, code));
                }
            }
            const openInbox = this._opener(inbox);
            if (openInbox)
                this._item(inbox ? '受信トレイを開く' : 'メールアプリを開く', openInbox);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (!results.length)
            this._item('メールのアカウントがありません', null);
        this._item('アカウントを追加・管理', () => this._openAccounts());
        this._item('今すぐ確認', () => this._refresh());
    }

    _item(label, activate) {
        const item = new PopupMenu.PopupMenuItem(label);
        item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        item.label.style = 'max-width: 28em;';
        if (activate)
            item.connect('activate', activate);
        else
            item.setSensitive(false);
        this.menu.addMenuItem(item);
    }

    _openAccounts() {
        Gio.Subprocess.new(['gnome-control-center', 'online-accounts'], Gio.SubprocessFlags.NONE);
    }

    destroy() {
        GLib.Source.remove(this._timer);
        this._cancellable.cancel();
        this._client.abort();
        this._source?.destroy();
        super.destroy();
    }
});

export default class TopbarMail extends Extension {
    enable() {
        this._indicator = new Indicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator.destroy();
        this._indicator = null;
    }
}
