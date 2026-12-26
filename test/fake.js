// Fake GNOME Online Accounts and Gmail feed for test/shell.sh. Run with gjs.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

const GOA = 'org.gnome.OnlineAccounts';
const variant = value => new GLib.Variant(typeof value === 'boolean' ? 'b' : 's', value);
const account = (address, type = 'google', disabled = false) => ({
    [`${GOA}.Account`]: {
        ProviderType: variant(type), MailDisabled: variant(disabled), PresentationIdentity: variant(address),
    },
});
const objects = {
    [`/org/gnome/OnlineAccounts/Accounts/a1`]: account('one@example.com'),
    [`/org/gnome/OnlineAccounts/Accounts/a2`]: account('two@example.com'),
    [`/org/gnome/OnlineAccounts/Accounts/a3`]: account('off@example.com', 'google', true),
    [`/org/gnome/OnlineAccounts/Accounts/a4`]: account('other@example.com', 'owncloud'),
};
const manager = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.freedesktop.DBus.ObjectManager">
<method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>`,
{GetManagedObjects: () => objects});
manager.export(Gio.DBus.session, '/org/gnome/OnlineAccounts');
for (const name of ['a1', 'a2']) {
    Gio.DBusExportedObject.wrapJSObject(`<node><interface name="${GOA}.OAuth2Based">
<method name="GetAccessToken"><arg type="s" direction="out"/><arg type="i" direction="out"/></method></interface></node>`,
    {GetAccessToken: () => [name, 3600]}).export(Gio.DBus.session, `/org/gnome/OnlineAccounts/Accounts/${name}`);
}

let calls = 0;
const entry = id => `<entry><title>Subject ${id}</title><link href="https://mail.google.com/mail?message_id=${id}"/>
<issued>2026-12-26T06:54:00Z</issued><id>${id}</id><author><name>Sender</name></author></entry>`;
const server = new Soup.Server();
server.add_handler('/', (_server, message) => {
    // a2 is refused, so one failing account must not hide the other.
    if (message.get_request_headers().get_one('Authorization') !== 'Bearer a1') {
        message.set_status(401, null);
        return;
    }
    const ids = ++calls > 1 ? [2, 1] : [1];
    const body = `<feed><fullcount>${ids.length}</fullcount>${ids.map(entry).join('')}</feed>`;
    message.set_status(200, null);
    message.set_response('application/atom+xml', Soup.MemoryUse.COPY, new TextEncoder().encode(body));
});
server.listen_local(Number(ARGV[0]), Soup.ServerListenOptions.IPV4_ONLY);
Gio.bus_own_name(Gio.BusType.SESSION, GOA, Gio.BusNameOwnerFlags.NONE, null, () => print('ready'), null);
new GLib.MainLoop(null, false).run();
