// Checks the accounts of this session the way the extension does and prints
// counts only, never senders or subjects. Run with gjs -m.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {MailClient} from '../extension/accounts.js';
import {findCode} from '../extension/code.js';

async function main() {
    const client = new MailClient();
    const cancellable = new Gio.Cancellable();
    const accounts = await client.accounts(cancellable);
    if (!accounts.length) {
        print('メールのアカウントがありません。設定 → オンラインアカウント で追加してください。');
        return 1;
    }
    let failed = 0;
    for (const account of accounts) {
        try {
            const {count, messages} = await client.check(account, cancellable);
            const codes = messages.filter(m => m.code === undefined ? findCode(m.subject, m.summary) : m.code).length;
            print(`OK  ${account.provider}  ${account.address}  未読 ${count}、取得 ${messages.length}、認証コードあり ${codes}`);
        } catch (error) {
            print(`NG  ${account.provider}  ${account.address}  ${error.message}`);
            failed = 1;
        }
    }
    return failed;
}

const loop = new GLib.MainLoop(null, false);
let status = 1;
main()
    .then(code => (status = code))
    .catch(logError)
    .finally(() => loop.quit());
loop.run();
System.exit(status);
