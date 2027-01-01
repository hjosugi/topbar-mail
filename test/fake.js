// Fake GNOME Online Accounts, Gmail feed, Microsoft Graph and IMAP server for
// test/shell.sh. Run with gjs: fake.js PORT CERT KEY. IMAP listens with TLS on
// PORT+1 and with STARTTLS on PORT+2.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

const [port, certFile, keyFile] = [Number(ARGV[0]), ARGV[1], ARGV[2]];
const GOA = 'org.gnome.OnlineAccounts';
const GOA_PATH = '/org/gnome/OnlineAccounts';
const variant = value => new GLib.Variant(typeof value === 'boolean' ? 'b' : 's', value);
const account = (address, type = 'google', disabled = false) => ({
    [`${GOA}.Account`]: {
        ProviderIcon: variant('mail-unread-symbolic'), ProviderName: variant(type),
        ProviderType: variant(type), MailDisabled: variant(disabled), PresentationIdentity: variant(address),
    },
});
const imap = (address, imapPort, starttls, acceptErrors) => ({
    ...account(address, 'imap_smtp'),
    [`${GOA}.Mail`]: {
        ImapSupported: variant(true), ImapHost: variant(`localhost:${imapPort}`), ImapUserName: variant(address),
        ImapUseSsl: variant(!starttls), ImapUseTls: variant(starttls), ImapAcceptSslErrors: variant(acceptErrors),
    },
});
const objects = {
    [`${GOA_PATH}/Accounts/a1`]: account('one@example.com'),
    [`${GOA_PATH}/Accounts/a2`]: account('two@example.com'),
    [`${GOA_PATH}/Accounts/a3`]: account('off@example.com', 'google', true),
    [`${GOA_PATH}/Accounts/a4`]: account('other@example.com', 'owncloud'),
    [`${GOA_PATH}/Accounts/a5`]: account('ms@example.com', 'ms_graph'),
    [`${GOA_PATH}/Accounts/a6`]: imap('tls@example.com', port + 1, false, true),
    [`${GOA_PATH}/Accounts/a7`]: imap('starttls@example.com', port + 2, true, true),
    // The certificate is self-signed, so this account must not log in.
    [`${GOA_PATH}/Accounts/a8`]: imap('strict@example.com', port + 1, false, false),
};
// Exported objects vanish from the bus once collected, so they are kept here.
const exported = globalThis.exported = [];
function serve(xml, methods, path) {
    const object = Gio.DBusExportedObject.wrapJSObject(xml, methods);
    object.export(Gio.DBus.session, path);
    exported.push(object);
}
serve(`<node><interface name="org.freedesktop.DBus.ObjectManager">
<method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method></interface></node>`,
{GetManagedObjects: () => objects}, GOA_PATH);
for (const name of ['a1', 'a2', 'a5']) {
    serve(`<node><interface name="${GOA}.OAuth2Based">
<method name="GetAccessToken"><arg type="s" direction="out"/><arg type="i" direction="out"/></method></interface></node>`,
    {GetAccessToken: () => [name, 3600]}, `${GOA_PATH}/Accounts/${name}`);
}
for (const name of ['a6', 'a7', 'a8']) {
    serve(`<node><interface name="${GOA}.PasswordBased">
<method name="GetPassword"><arg type="s" direction="in"/><arg type="s" direction="out"/></method></interface></node>`,
    {GetPassword: id => (id === 'imap-password' ? 'se"cret' : '')}, `${GOA_PATH}/Accounts/${name}`);
}

// Each service has one new message from its second check on.
const checks = {};
const next = name => (checks[name] = (checks[name] ?? 0) + 1) > 1 ? [2, 1] : [1];

let feedIds = [1];
const entry = id => `<entry><title>Subject ${id}</title><summary>Hello</summary>
<link href="https://mail.google.com/mail?message_id=${id}"/>
<issued>2026-12-26T06:54:00Z</issued><id>${id}</id><author><name>Sender</name></author></entry>`;
const graphMessage = id => ({
    id: `g${id}`, subject: `Graph ${id}`, receivedDateTime: `2026-12-26T06:5${id}:00Z`,
    bodyPreview: id === 1 ? '認証コード: 246810' : 'Hello', webLink: 'https://outlook.office365.com/owa/?ItemID=1',
    from: {emailAddress: {name: 'Sender'}},
});

const server = new Soup.Server();
server.add_handler('/', (_server, message) => {
    const path = message.get_uri().get_path();
    const token = message.get_request_headers().get_one('Authorization');
    const send = (type, body) => {
        message.set_status(200, null);
        message.set_response(type, Soup.MemoryUse.COPY, new TextEncoder().encode(body));
    };
    if (path === '/graph/messages' && token === 'Bearer a5') {
        send('application/json', JSON.stringify({value: next('graph').map(graphMessage)}));
    } else if (path === '/graph' && token === 'Bearer a5') {
        send('application/json', JSON.stringify({unreadItemCount: 7}));
    } else if (path === '/' && token === 'Bearer a1') {
        feedIds = next('feed');
        send('application/atom+xml',
            `<feed><fullcount>${feedIds.length}</fullcount>${feedIds.map(entry).join('')}</feed>`);
    } else {
        // a2 is refused, so one failing account must not hide the others.
        message.set_status(401, null);
    }
});
server.listen_local(port, Soup.ServerListenOptions.IPV4_ONLY);

const certificate = Gio.TlsCertificate.new_from_files(certFile, keyFile);
const literal = text => `{${new TextEncoder().encode(text).length}}\r\n${text}`;
const b64 = text => GLib.base64_encode(new TextEncoder().encode(text));
const imapMessage = uid => `* ${uid} FETCH (UID ${uid} INTERNALDATE "26-Dec-2026 06:54:00 +0000" ` +
    'BODY[HEADER.FIELDS (FROM SUBJECT CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] ' +
    literal(`From: Sender <s@example.com>\r\nSubject: =?UTF-8?B?${b64(`IMAP 件名 ${uid}`)}?=\r\n` +
        'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n') +
    ` BODY[TEXT]<0> ${literal(b64(uid === 1 ? 'Your verification code is 135790' : 'Hello'))})\r\n`;

function serveImap(socket, starttls) {
    let stream, input;
    const send = text => stream.get_output_stream().write_all(new TextEncoder().encode(text), null);
    const read = () => input.read_line_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
        try {
            const [bytes] = source.read_line_finish(result);
            if (bytes !== null)
                handle(new TextDecoder().decode(bytes).replace(/\r$/, ''));
        } catch {
            socket.close(null);
        }
    });
    const use = next_ => {
        stream = next_;
        input = new Gio.DataInputStream({base_stream: stream.get_input_stream()});
    };
    const secure = then => {
        const tls = Gio.TlsServerConnection.new(stream, certificate);
        tls.handshake_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try {
                source.handshake_finish(result);
                use(tls);
                then();
            } catch {
                socket.close(null);
            }
        });
    };
    let encrypted = false, ids = [];
    function handle(line) {
        const [tag, ...rest] = line.split(' ');
        const command = rest.join(' ');
        if (command === 'STARTTLS' && starttls) {
            send(`${tag} OK begin\r\n`);
            encrypted = true;
            secure(read);
            return;
        }
        if (command.startsWith('LOGIN')) {
            const ok = encrypted && /^LOGIN "\w+@example\.com" "se\\"cret"$/.test(command);
            send(`${tag} ${ok ? 'OK' : 'NO'} login\r\n`);
        } else if (command.startsWith('UID SEARCH')) {
            ids = next(`imap${starttls}`);
            send(`* SEARCH ${[...ids].reverse().join(' ')}\r\n${tag} OK done\r\n`);
        } else if (command.startsWith('UID FETCH')) {
            send(`${command.split(' ')[2].split(',').map(Number).map(imapMessage).join('')}${tag} OK done\r\n`);
        } else {
            send(`${tag} OK done\r\n`);
        }
        read();
    }
    use(socket);
    const greet = () => {
        send('* OK ready\r\n');
        read();
    };
    if (starttls) {
        greet();
    } else {
        encrypted = true;
        secure(greet);
    }
}

for (const [offset, starttls] of [[1, false], [2, true]]) {
    const service = new Gio.SocketService();
    service.add_inet_port(port + offset, null);
    service.connect('incoming', (_service, socket) => {
        serveImap(socket, starttls);
        return true;
    });
    service.start();
}

Gio.bus_own_name(Gio.BusType.SESSION, GOA, Gio.BusNameOwnerFlags.NONE, null, () => print('ready'), null);
new GLib.MainLoop(null, false).run();
