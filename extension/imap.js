// A read-only IMAP check of the inbox. No GNOME imports, so node can test it.
// The transport gives readLine(), readBytes(size), write(text) and startTls().
import {decodeWords, parseHeaders, senderName, snippet} from './mime.js';
import {findCode} from './code.js';

const MAX_LITERAL = 1 << 20;
const ITEMS = 'UID INTERNALDATE ' +
    'BODY.PEEK[HEADER.FIELDS (FROM SUBJECT CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] ' +
    'BODY.PEEK[TEXT]<0.65536>';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function quote(value) {
    if (/[\r\n\0]/.test(value))
        throw new Error('IMAP のユーザー名かパスワードに改行があります');
    return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

// "27-Dec-2026 10:00:00 +0900" to ISO 8601.
function isoDate(value = '') {
    const match = value.match(/^\s*(\d+)-(\w{3})-(\d{4}) ([\d:]{8}) ([+-]\d\d)(\d\d)/);
    if (!match)
        return '';
    const [, day, month, year, time, hours, minutes] = match;
    const number = String(MONTHS.indexOf(month) + 1).padStart(2, '0');
    return `${year}-${number}-${day.padStart(2, '0')}T${time}${hours}:${minutes}`;
}

// A FETCH item arrives as a literal or, when short, as a quoted string.
function section({line, literals}, name) {
    const match = line.match(new RegExp(
        `BODY\\[${name}[^\\]]*\\](?:<\\d+>)? (?:\\u0000(\\d+)\\u0000|"((?:[^"\\\\]|\\\\.)*)")`, 'i'));
    if (!match)
        return new Uint8Array();
    if (match[1] !== undefined)
        return literals[Number(match[1])];
    return new TextEncoder().encode(match[2].replace(/\\(.)/g, '$1'));
}

// Returns the unread count and the newest unread messages. `cache` keeps the
// messages already read, so that a check downloads only new ones.
export async function checkInbox(io, {user, password, starttls}, {limit, cache}) {
    let tags = 0;

    async function response() {
        let line = await io.readLine();
        const literals = [];
        let match;
        while ((match = line.match(/\{(\d+)\}$/))) {
            const size = Number(match[1]);
            if (size > MAX_LITERAL)
                throw new Error('IMAP の応答が大きすぎます');
            literals.push(await io.readBytes(size));
            line = `${line.slice(0, match.index)}\0${literals.length - 1}\0${await io.readLine()}`;
        }
        return {line, literals};
    }

    async function command(text, failure) {
        const tag = `A${++tags}`;
        await io.write(`${tag} ${text}\r\n`);
        const untagged = [];
        for (;;) {
            const reply = await response();
            if (!reply.line.startsWith(`${tag} `)) {
                untagged.push(reply);
                continue;
            }
            const status = reply.line.slice(tag.length + 1);
            if (!/^OK\b/i.test(status))
                throw new Error(failure ?? `IMAP: ${status}`);
            return untagged;
        }
    }

    if (!/^\* OK\b/i.test((await response()).line))
        throw new Error('IMAP サーバーに接続を断られました');
    if (starttls) {
        await command('STARTTLS');
        await io.startTls();
    }
    await command(`LOGIN ${quote(user)} ${quote(password)}`, 'IMAP にログインできません');
    const inbox = await command('EXAMINE INBOX');
    const validity = inbox.map(r => r.line.match(/\[UIDVALIDITY (\d+)\]/i)?.[1]).find(Boolean) ?? '0';
    const found = await command('UID SEARCH UNSEEN UNDELETED');
    // SEARCH can return thousands of UIDs, in any order. Keep only the top
    // few in descending order, without splitting or sorting the entire line.
    let count = 0;
    const newest = [];
    for (const {line} of found) {
        if (!/^\* SEARCH /i.test(line))
            continue;
        const numbers = / +(\d+)/gy;
        numbers.lastIndex = '* SEARCH'.length;
        let match;
        while ((match = numbers.exec(line))) {
            count++;
            const uid = Number(match[1]);
            let i = newest.length;
            while (i > 0 && newest[i - 1] < uid)
                i--;
            if (i < limit) {
                newest.splice(i, 0, uid);
                if (newest.length > limit)
                    newest.pop();
            }
        }
    }
    const key = uid => `${validity}:${uid}`;
    const wanted = newest.filter(uid => !cache.has(key(uid)));
    if (wanted.length) {
        for (const reply of await command(`UID FETCH ${wanted.join(',')} (${ITEMS})`)) {
            const uid = Number(reply.line.match(/^\* \d+ FETCH \(.*?\bUID (\d+)/i)?.[1]);
            if (!wanted.includes(uid))
                continue;
            const headers = parseHeaders(new TextDecoder().decode(section(reply, 'HEADER')));
            const subject = decodeWords(headers.subject ?? '').trim();
            cache.set(key(uid), {
                id: key(uid),
                order: uid,
                from: senderName(headers.from),
                subject,
                date: isoDate(reply.line.match(/INTERNALDATE "([^"]+)"/i)?.[1]),
                code: findCode(subject, snippet(headers, section(reply, 'TEXT'))),
                url: null,
            });
        }
    }
    await io.write(`A${++tags} LOGOUT\r\n`);

    const keep = new Set(newest.map(key));
    for (const id of cache.keys()) {
        if (!keep.has(id))
            cache.delete(id);
    }
    return {count, messages: newest.map(uid => cache.get(key(uid))).filter(Boolean)};
}
