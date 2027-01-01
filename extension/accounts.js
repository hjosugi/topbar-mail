// Reads the mail accounts of GNOME Online Accounts and their unread mail. No
// Shell imports, so tools/check.js can run it under plain gjs.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {inboxUrl, messageUrl, parseFeed} from './feed.js';
import {folderUrl, messagesUrl, parseGraph, webInbox} from './graph.js';
import {checkInbox} from './imap.js';

const FEED = 'https://mail.google.com/mail/feed/atom';
const GRAPH = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox';
const TIMEOUT_SECONDS = 30;
const IMAP_MESSAGES = 5;

const GOA = 'org.gnome.OnlineAccounts';
const GOA_PATH = '/org/gnome/OnlineAccounts';

// GNOME Online Accounts is called over D-Bus: its typelib is not on the
// Shell's search path on every distribution (NixOS).
Gio._promisify(Gio.DBusConnection.prototype, 'call', 'call_finish');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');
Gio._promisify(Gio.SocketClient.prototype, 'connect_to_host_async', 'connect_to_host_finish');
Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');
Gio._promisify(Gio.OutputStream.prototype, 'write_bytes_async', 'write_bytes_finish');

async function goaCall(path, iface, method, parameters, cancellable) {
    const reply = await Gio.DBus.session.call(GOA, path, iface, method, parameters, null,
        Gio.DBusCallFlags.NONE, -1, cancellable);
    return reply.recursiveUnpack();
}

// GJS resolves tls.handshake_async to the method of Gio.DtlsConnection, so the
// one of Gio.TlsConnection is named here.
function handshake(tls, cancellable) {
    const {handshake_async: begin, handshake_finish: finish} = Gio.TlsConnection.prototype;
    return new Promise((resolve, reject) => {
        begin.call(tls, GLib.PRIORITY_DEFAULT, cancellable, (_source, result) => {
            try {
                resolve(finish.call(tls, result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

// A connection whose reads and writes follow imap.js. Like GNOME Online
// Accounts, it never sends the password without TLS.
async function connectImap({host, starttls, acceptErrors}, cancellable) {
    const port = starttls ? 143 : 993;
    const client = new Gio.SocketClient({timeout: TIMEOUT_SECONDS});
    const socket = await client.connect_to_host_async(host, port, cancellable);
    let stream, input;
    const use = next => {
        stream = next;
        input = new Gio.DataInputStream({base_stream: next.get_input_stream(), close_base_stream: false});
    };
    const io = {
        async startTls() {
            const tls = Gio.TlsClientConnection.new(stream, Gio.NetworkAddress.parse(host, port));
            // Set in Online Accounts by the person who added the account. The
            // accept-certificate signal can come from another thread, where GJS
            // blocks the handler and the certificate is refused.
            if (acceptErrors)
                tls.validation_flags = Gio.TlsCertificateFlags.NO_FLAGS;
            await handshake(tls, cancellable);
            use(tls);
        },
        async readLine() {
            const [line] = await input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable);
            if (line === null)
                throw new Error('IMAP の接続が切れました');
            return new TextDecoder().decode(line).replace(/\r$/, '');
        },
        async readBytes(size) {
            const out = new Uint8Array(size);
            for (let done = 0; done < size;) {
                const chunk = await input.read_bytes_async(size - done, GLib.PRIORITY_DEFAULT, cancellable);
                if (!chunk.get_size())
                    throw new Error('IMAP の接続が切れました');
                out.set(chunk.get_data(), done);
                done += chunk.get_size();
            }
            return out;
        },
        async write(text) {
            let bytes = new TextEncoder().encode(text);
            while (bytes.length) {
                const sent = await stream.get_output_stream().write_bytes_async(
                    new GLib.Bytes(bytes), GLib.PRIORITY_DEFAULT, cancellable);
                bytes = bytes.subarray(sent);
            }
        },
        close: () => socket.close(null),
    };
    use(socket);
    try {
        if (!starttls)
            await io.startTls();
    } catch (error) {
        io.close();
        throw error;
    }
    return io;
}

// The socket timeout bounds each read; this bounds the whole task.
async function withDeadline(cancellable, task) {
    const own = new Gio.Cancellable();
    const link = cancellable.connect(() => own.cancel());
    let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TIMEOUT_SECONDS, () => {
        timer = 0;
        own.cancel();
        return GLib.SOURCE_REMOVE;
    });
    try {
        return await task(own);
    } catch (error) {
        if (own.is_cancelled() && !cancellable.is_cancelled())
            throw new Error('時間内に応答がありません');
        throw error;
    } finally {
        if (timer)
            GLib.Source.remove(timer);
        cancellable.disconnect(link);
    }
}

export class MailClient {
    constructor() {
        this._session = new Soup.Session({timeout: TIMEOUT_SECONDS});
        this._imapCache = new Map(); // account path -> messages already read
        this._checks = {
            google: (account, cancellable) => this._google(account, cancellable),
            ms_graph: (account, cancellable) => this._microsoft(account, cancellable),
            imap_smtp: (account, cancellable) => this._imap(account, cancellable),
        };
    }

    // `inbox` is the web address of the inbox, or null for the mail program.
    async accounts(cancellable) {
        const [objects] = await goaCall(GOA_PATH, 'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects', null, cancellable);
        const accounts = Object.entries(objects).flatMap(([path, interfaces]) => {
            const account = interfaces[`${GOA}.Account`];
            const mail = interfaces[`${GOA}.Mail`];
            const provider = account?.ProviderType;
            if (!(provider in this._checks) || account.MailDisabled)
                return [];
            if (provider === 'imap_smtp' && !mail?.ImapSupported)
                return [];
            const address = account.PresentationIdentity;
            const inbox = {google: inboxUrl(address), ms_graph: webInbox(address), imap_smtp: null}[provider];
            return [{path, provider, address, inbox, mail}];
        });
        const active = new Set(accounts.filter(a => a.provider === 'imap_smtp').map(a => a.path));
        for (const path of this._imapCache.keys()) {
            if (!active.has(path))
                this._imapCache.delete(path);
        }
        return accounts;
    }

    // Resolves to {count, messages}, newest first.
    check(account, cancellable) {
        return this._checks[account.provider](account, cancellable);
    }

    abort() {
        this._session.abort();
    }

    async _token(path, cancellable) {
        const [token] = await goaCall(path, `${GOA}.OAuth2Based`, 'GetAccessToken', null, cancellable);
        return token;
    }

    async _get(url, token, cancellable) {
        const message = Soup.Message.new('GET', url);
        message.request_headers.append('Authorization', `Bearer ${token}`);
        const bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
        if (message.get_status() !== Soup.Status.OK)
            throw new Error(`HTTP ${message.get_status()}`);
        return new TextDecoder().decode(bytes.get_data());
    }

    async _google({path, address}, cancellable) {
        const token = await this._token(path, cancellable);
        const {count, messages} = parseFeed(await this._get(FEED, token, cancellable));
        return {count, messages: messages.map(m => ({...m, url: messageUrl(m.link, address)}))};
    }

    async _microsoft({path, address}, cancellable) {
        const token = await this._token(path, cancellable);
        const [folder, list] = await Promise.all([
            this._get(folderUrl(GRAPH), token, cancellable),
            this._get(messagesUrl(GRAPH), token, cancellable),
        ]);
        return parseGraph(folder, list, address);
    }

    async _imap({path, mail}, cancellable) {
        const [password] = await goaCall(path, `${GOA}.PasswordBased`, 'GetPassword',
            new GLib.Variant('(s)', ['imap-password']), cancellable);
        const starttls = !mail.ImapUseSsl && mail.ImapUseTls;
        if (!this._imapCache.has(path))
            this._imapCache.set(path, new Map());
        return withDeadline(cancellable, async deadline => {
            const io = await connectImap(
                {host: mail.ImapHost, starttls, acceptErrors: mail.ImapAcceptSslErrors}, deadline);
            try {
                return await checkInbox(io, {user: mail.ImapUserName, password, starttls},
                    {limit: IMAP_MESSAGES, cache: this._imapCache.get(path)});
            } finally {
                io.close();
            }
        });
    }
}
