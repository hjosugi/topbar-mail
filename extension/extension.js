import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {MailClient} from './accounts.js';
import {badge} from './badge.js';
import {findCode} from './code.js';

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
    _init(extension) {
        super._init(0.5, 'Topbar Mail');
        const box = new St.BoxLayout();
        box.add_child(new St.Icon({icon_name: 'mail-unread-symbolic', style_class: 'system-status-icon'}));
        this._count = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._count);
        this.add_child(box);

        this._cancellable = new Gio.Cancellable();
        this._client = new MailClient();
        this._settings = extension.getSettings();
        this._results = [];
        this._seen = new Map(); // account path -> {ids, top}
        this._source = null;
        this._busy = false;
        this._checked = null; // time of the last check that reached an account

        // Keep actions above the scrolling area even with a very long mail list.
        this.menu.addAction('設定', () => extension.openPreferences());
        this._accountItem = this.menu.addAction('アカウントを追加・管理', () => this._openAccounts());
        this._checkItem = new PopupMenu.PopupMenuItem('今すぐ確認');
        // No activate signal: keep the menu open to show progress.
        this._checkItem.activate = () => this._refresh();
        this.menu.addMenuItem(this._checkItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._accounts = new PopupMenu.PopupMenuSection();
        const scroll = new St.ScrollView({overlay_scrollbars: true, child: this._accounts.box});
        scroll._delegate = this._accounts;
        this._accounts.actor = scroll;
        this._accounts.connect('active-changed', (_section, item) => {
            if (item)
                ensureActorVisibleInScrollView(scroll, item);
        });
        this.menu.addMenuItem(this._accounts);
        this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._render();
                this._refresh();
            }
        });
        this.menu.connect('menu-closed', () => this._accounts.removeAll());
        this._settings.connectObject(
            'changed::interval-minutes', () => this._schedule(),
            'changed::show-count', () => this._updateCount(),
            'changed::notification-mode', () => this._source?.destroy(),
            'changed::notification-detail', () => this._source?.destroy(), this);
        this._schedule();
        this._refresh();
    }

    _schedule() {
        if (this._timer)
            GLib.Source.remove(this._timer);
        const seconds = this._settings.get_int('interval-minutes') * 60;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _refresh() {
        if (this._busy)
            return;
        this._busy = true;
        this._showStatus();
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
            const paths = new Set(accounts.map(a => a.path));
            for (const path of this._seen.keys()) {
                if (!paths.has(path))
                    this._seen.delete(path);
            }
            results.forEach(result => this._announce(result));
            if (results.some(r => !r.error))
                this._checked = GLib.DateTime.new_now_local().format('%H:%M');
            // Keep only the fields needed for the next menu opening.
            this._results = results.map(({address, count, messages, inbox, error}) => ({
                address, count, inbox, error,
                messages: messages?.slice(0, PER_ACCOUNT).map(({date, from, subject, url, summary, code}) =>
                    ({date, from, subject, url, code: code === undefined ? findCode(subject, summary) : code})),
            }));
            this._updateCount();
            if (this.menu.isOpen)
                this._render();
        } catch (error) {
            if (!cancellable.is_cancelled())
                logError(error, 'topbar-mail');
        } finally {
            this._busy = false;
            if (!cancellable.is_cancelled())
                this._showStatus();
        }
    }

    _showStatus() {
        const last = this._checked ? `（最終確認 ${this._checked}）` : '';
        this._checkItem.label.text = this._busy ? '確認中…' : `今すぐ確認${last}`;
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
        const mode = this._settings.get_uint('notification-mode');
        if (!seen || mode === 0)
            return;
        const detail = this._settings.get_uint('notification-detail');
        for (const mail of messages.filter(m => !seen.ids.has(m.id) && !(m.order < seen.top)).reverse()) {
            if (!this._source) {
                this._source = new MessageTray.Source({title: 'メール', iconName: 'mail-unread-symbolic'});
                this._source.connect('destroy', () => (this._source = null));
                Main.messageTray.add(this._source);
            }
            const notification = new MessageTray.Notification({
                source: this._source,
                title: detail === 2 ? mail.subject || '(件名なし)' : '新着メールがあります',
                body: detail === 2 ? `${mail.from} → ${address}` : detail === 1 ? mail.from : '',
                urgency: mode === 1 ? MessageTray.Urgency.LOW : MessageTray.Urgency.NORMAL,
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

    _updateCount() {
        const total = this._results.reduce((sum, r) => sum + (r.count ?? 0), 0);
        const failed = this._results.some(r => r.error);
        this._count.text = badge(this._settings.get_boolean('show-count') ? total : 0, failed);
    }

    _render() {
        this._accounts.removeAll();

        for (const {address, count, messages, inbox, error} of this._results) {
            const header = error ? `${address}　取得できません` : `${address}　未読 ${count}`;
            this._accounts.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(header));
            if (error)
                this._item(error, () => this._openAccounts());
            for (const mail of messages ?? []) {
                this._item(`${when(mail.date)}　${mail.from}\n${mail.subject || '(件名なし)'}`,
                    this._opener(mail.url));
                const {code} = mail;
                if (code) {
                    this._item(`認証コード ${code} をコピー`, () =>
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, code));
                }
            }
            const openInbox = this._opener(inbox);
            if (openInbox)
                this._item(inbox ? '受信トレイを開く' : 'メールアプリを開く', openInbox);
        }

        if (!this._results.length)
            this._item('メールのアカウントがありません', null);
    }

    _item(label, activate) {
        const item = new PopupMenu.PopupMenuItem(label);
        item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        item.label.style = 'max-width: 28em;';
        if (activate)
            item.connect('activate', activate);
        else
            item.setSensitive(false);
        this._accounts.addMenuItem(item);
    }

    async _openAccounts() {
        this._accountItem.label.text = 'アカウントを追加・管理';
        try {
            // Switch panels even if Settings is already running.
            const panel = new GLib.Variant('(sav)', ['online-accounts', []]);
            await Gio.DBus.session.call('org.gnome.Settings', '/org/gnome/Settings',
                'org.gtk.Actions', 'Activate', new GLib.Variant('(sava{sv})', ['launch-panel', [panel], {}]),
                null, Gio.DBusCallFlags.NONE, -1, this._cancellable);
        } catch (error) {
            if (this._cancellable.is_cancelled())
                return;
            try {
                const app = Shell.AppSystem.get_default().lookup_app('gnome-online-accounts-panel.desktop');
                if (app) {
                    app.activate();
                    return;
                }
            } catch (launchError) {
                logError(launchError, 'topbar-mail');
            }
            this._accountItem.label.text = 'アカウント設定を開けません（再試行）';
            logError(error, 'topbar-mail');
        }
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
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator.destroy();
        this._indicator = null;
    }
}
