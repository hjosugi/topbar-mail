import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {inboxUrl, messageUrl, parseFeed} from './feed.js';

const INTERVAL_SECONDS = 60;
const PER_ACCOUNT = 5;
const FEED = 'https://mail.google.com/mail/feed/atom';

const GOA = 'org.gnome.OnlineAccounts';
const GOA_PATH = '/org/gnome/OnlineAccounts';

// GNOME Online Accounts is called over D-Bus: its typelib is not on the
// Shell's search path on every distribution (NixOS).
Gio._promisify(Gio.DBusConnection.prototype, 'call', 'call_finish');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

async function goaCall(path, iface, method, cancellable) {
    const reply = await Gio.DBus.session.call(GOA, path, iface, method, null, null,
        Gio.DBusCallFlags.NONE, -1, cancellable);
    return reply.recursiveUnpack();
}

async function googleAccounts(cancellable) {
    const [objects] = await goaCall(GOA_PATH, 'org.freedesktop.DBus.ObjectManager',
        'GetManagedObjects', cancellable);
    return Object.entries(objects).flatMap(([path, interfaces]) => {
        const account = interfaces[`${GOA}.Account`];
        if (account?.ProviderType !== 'google' || account.MailDisabled)
            return [];
        return [{path, address: account.PresentationIdentity}];
    });
}

function open(url) {
    Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1));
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
        this._session = new Soup.Session({timeout: 30});
        this._seen = new Map(); // address -> Set of unread ids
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
            const accounts = await googleAccounts(cancellable);
            const results = await Promise.all(accounts.map(account => this._fetch(account, cancellable)));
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

    async _fetch({path, address}, cancellable) {
        try {
            const [token] = await goaCall(path, `${GOA}.OAuth2Based`, 'GetAccessToken', cancellable);
            const message = Soup.Message.new('GET', FEED);
            message.request_headers.append('Authorization', `Bearer ${token}`);
            const bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
            if (message.get_status() !== Soup.Status.OK)
                throw new Error(`HTTP ${message.get_status()}`);
            return {address, ...parseFeed(new TextDecoder().decode(bytes.get_data()))};
        } catch (error) {
            return {address, error: error.message};
        }
    }

    // Mail already unread at the first successful check is not announced.
    _announce({address, messages}) {
        if (!messages)
            return;
        const seen = this._seen.get(address);
        this._seen.set(address, new Set(messages.map(m => m.id)));
        if (!seen)
            return;
        for (const mail of messages.filter(m => !seen.has(m.id)).reverse()) {
            if (!this._source) {
                this._source = new MessageTray.Source({title: 'Gmail', iconName: 'mail-unread-symbolic'});
                this._source.connect('destroy', () => (this._source = null));
                Main.messageTray.add(this._source);
            }
            const notification = new MessageTray.Notification({
                source: this._source,
                title: mail.subject || '(件名なし)',
                body: `${mail.from} → ${address}`,
            });
            notification.connect('activated', () => open(messageUrl(mail.link, address)));
            this._source.addNotification(notification);
        }
    }

    _render(results) {
        const total = results.reduce((sum, r) => sum + (r.count ?? 0), 0);
        const failed = results.some(r => r.error);
        this._count.text = `${total || ''}${failed ? ' !' : ''}`;
        this.menu.removeAll();

        for (const {address, count, messages, error} of results) {
            const header = error ? `${address}　取得できません` : `${address}　未読 ${count}`;
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(header));
            if (error)
                this._item(error, () => this._openAccounts());
            for (const mail of messages?.slice(0, PER_ACCOUNT) ?? []) {
                this._item(`${when(mail.date)}　${mail.from}\n${mail.subject || '(件名なし)'}`,
                    () => open(messageUrl(mail.link, address)));
            }
            this._item('受信トレイを開く', () => open(inboxUrl(address)));
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (!results.length)
            this._item('Google アカウントがありません', null);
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
        this._session.abort();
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
