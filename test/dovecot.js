// The client half of dovecot.sh, run with gjs: `passwords` fills the private
// keyring, `check` reads the accounts through the extension's own client.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const env = name => GLib.getenv(name);

if (ARGV[0] === 'passwords') {
    const {default: Secret} = await import('gi://Secret?version=1');
    const schema = Secret.Schema.new('org.gnome.OnlineAccounts', Secret.SchemaFlags.NONE,
        {'goa-identity': Secret.SchemaAttributeType.STRING});
    const passwords = {ssl: 'se"cr\\et 1', starttls: 'se"cr\\et 1', strict: 'se"cr\\et 1', big: 'plain', wrong: 'no'};
    for (const [name, password] of Object.entries(passwords)) {
        const value = new GLib.Variant('a{sv}', {'imap-password': new GLib.Variant('s', password)}).print(true);
        Secret.password_store_sync(schema, {'goa-identity': `imap_smtp:gen0:account_${name}`},
            Secret.COLLECTION_DEFAULT, 'test', value, null);
    }
    System.exit(0);
}

const {MailClient} = await import(`file://${env('EXTENSION')}/accounts.js`);
const {findCode} = await import(`file://${env('EXTENSION')}/code.js`);
const client = new MailClient();
const cancellable = new Gio.Cancellable();
let failures = 0;
function same(what, got, want) {
    const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
    print(`${a === b ? 'ok  ' : 'FAIL'} ${what}${a === b ? '' : `\n     got  ${a}\n     want ${b}`}`);
    failures += a !== b;
}
const accounts = Object.fromEntries((await client.accounts(cancellable)).map(a => [a.address.split('@')[0], a]));
same('accounts from GNOME Online Accounts', Object.keys(accounts).sort(), ['big', 'ssl', 'starttls', 'strict', 'wrong']);
async function check(name) {
    const start = GLib.get_monotonic_time();
    try {
        const {count, messages} = await client.check(accounts[name], cancellable);
        return {count, messages, ms: Math.round((GLib.get_monotonic_time() - start) / 1000)};
    } catch (error) {
        return {error: error.message};
    }
}
const list = ({messages}) => messages?.map(m => [m.subject, findCode(m.subject, m.summary)]);
const want = [['empty "quoted" {5}', null], ['HTML のメール', '770246'], ['日本語の件名', '482913'],
    ['long body', '135790'], ['', null]];

for (const name of ['ssl', 'starttls']) {
    const result = await check(name);
    same(`${name}: unread, without read and deleted mail`, result.count ?? result.error, 6);
    same(`${name}: newest five with their codes`, list(result), want);
    same(`${name}: sender`, result.messages?.[0].from, '送信者');
}
// A certificate handler in JavaScript failed about one time in six.
const errors = [];
for (let i = 0; i < 30; i++)
    errors.push((await check(i % 2 ? 'ssl' : 'starttls')).error);
same('30 checks in a row', errors.filter(Boolean), []);
const big = await check('big');
same('5000 unread', [big.count ?? big.error, big.messages?.length], [5000, 5]);
print(`     in ${big.ms} ms`);
same('wrong password', (await check('wrong')).error, 'IMAP にログインできません');
same('self-signed certificate is refused', (await check('strict')).error, 'Unacceptable TLS certificate');

GLib.file_set_contents(`${env('MAILDIR')}/1766736100.M100.localhost`,
    'From: b@example.com\r\nSubject: new one\r\n\r\nYour code is 998877\r\n');
const again = await check('ssl');
same('a new message comes first', [again.count ?? again.error, list(again)?.[0]], [7, ['new one', '998877']]);
System.exit(failures ? 1 : 0);
