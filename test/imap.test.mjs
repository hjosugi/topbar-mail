import assert from 'node:assert/strict';
import {test} from 'node:test';
import {checkInbox} from '../extension/imap.js';

const encoder = new TextEncoder();
const literal = text => `{${encoder.encode(text).length}}\r\n${text}`;
const fetched = uid => `* ${uid} FETCH (UID ${uid} INTERNALDATE " 7-Dec-2026 10:00:00 +0900" ` +
    `BODY[HEADER.FIELDS (FROM SUBJECT CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] ` +
    `${literal(`From: =?utf-8?B?5bGx55Sw?= <y@example.com>\r\nSubject: 件名 ${uid}\r\n\r\n`)} ` +
    `BODY[TEXT]<0> ${uid === 2 ? '"Your code is 123456 \\"quoted\\""' : literal(`body ${uid}\r\n)\r\n`)})\r\n`;

// Answers each command the way a server would.
function server({unread = [3, 10, 2], login = 'OK', greeting = '* OK ready'} = {}) {
    const log = [];
    let input = encoder.encode(`${greeting}\r\n`);
    const reply = text => {
        const more = encoder.encode(text);
        const joined = new Uint8Array(input.length + more.length);
        joined.set(input);
        joined.set(more, input.length);
        input = joined;
    };
    const io = {
        async readLine() {
            const end = input.indexOf(10);
            assert.ok(end >= 0, 'read past the end');
            const line = new TextDecoder().decode(input.subarray(0, end)).replace(/\r$/, '');
            input = input.subarray(end + 1);
            return line;
        },
        async readBytes(size) {
            const out = input.slice(0, size);
            input = input.subarray(size);
            return out;
        },
        async startTls() {
            log.push('TLS');
        },
        async write(text) {
            const [tag, ...rest] = text.trimEnd().split(' ');
            const command = rest.join(' ');
            log.push(command);
            if (command.startsWith('LOGIN'))
                return reply(`${tag} ${login}\r\n`);
            if (command === 'EXAMINE INBOX')
                return reply(`* 9 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n${tag} OK [READ-ONLY] done\r\n`);
            if (command.startsWith('UID SEARCH'))
                return reply(`* SEARCH ${unread.join(' ')}\r\n${tag} OK done\r\n`);
            if (command.startsWith('UID FETCH')) {
                const uids = command.split(' ')[2].split(',').map(Number);
                return reply(`* 1 FETCH (FLAGS (\\Seen))\r\n${uids.reverse().map(fetched).join('')}${tag} OK done\r\n`);
            }
            if (command !== 'LOGOUT')
                reply(`${tag} OK done\r\n`);
        },
    };
    return {io, log};
}

const account = {user: 'me@example.com', password: 'p"a\\ss', starttls: false};

test('reads the unread count and the newest messages', async () => {
    const {io, log} = server();
    const cache = new Map();
    const {count, messages} = await checkInbox(io, account, {limit: 2, cache});
    assert.equal(count, 3);
    assert.deepEqual(messages.map(m => m.order), [10, 3]);
    assert.deepEqual(messages[0], {
        id: '7:10', order: 10, from: '山田', subject: '件名 10', date: '2026-12-07T10:00:00+09:00',
        code: null, url: null,
    });
    assert.equal(log[0], 'LOGIN "me@example.com" "p\\"a\\\\ss"');
    assert.ok(log.includes('EXAMINE INBOX'), 'read only');
    assert.match(log.find(c => c.startsWith('UID FETCH')), /^UID FETCH 10,3 .*BODY\.PEEK/);
});

test('downloads only new messages', async () => {
    const cache = new Map();
    await checkInbox(server({unread: [2, 3]}).io, account, {limit: 5, cache});
    assert.equal(cache.get('7:2').code, '123456');
    assert.ok(!('summary' in cache.get('7:2')));
    const {io, log} = server({unread: [3, 4]});
    const {messages} = await checkInbox(io, account, {limit: 5, cache});
    assert.deepEqual(messages.map(m => m.order), [4, 3]);
    assert.match(log.find(c => c.startsWith('UID FETCH')), /^UID FETCH 4 /);
    assert.deepEqual([...cache.keys()].sort(), ['7:3', '7:4']);
});

test('an empty inbox fetches nothing', async () => {
    const {io, log} = server({unread: []});
    assert.deepEqual(await checkInbox(io, account, {limit: 5, cache: new Map()}), {count: 0, messages: []});
    assert.ok(!log.some(c => c.startsWith('UID FETCH')));
});

test('STARTTLS comes before the password', async () => {
    const {io, log} = server();
    await checkInbox(io, {...account, starttls: true}, {limit: 1, cache: new Map()});
    assert.deepEqual(log.slice(0, 2), ['STARTTLS', 'TLS']);
});

test('reports a refused login without the password', async () => {
    const {io} = server({login: 'NO [AUTHENTICATIONFAILED] bad'});
    await assert.rejects(checkInbox(io, account, {limit: 1, cache: new Map()}),
        {message: 'IMAP にログインできません'});
    await assert.rejects(checkInbox(server({greeting: '* BYE busy'}).io, account, {limit: 1, cache: new Map()}));
    await assert.rejects(checkInbox(server().io, {...account, password: 'a\r\nA9 DELETE INBOX'},
        {limit: 1, cache: new Map()}));
});

test('counts a large unordered SEARCH but fetches and caches only the newest five', async () => {
    const unread = Array.from({length: 5000}, (_, i) => i * 2971 % 5000 + 1);
    const {io} = server({unread});
    const cache = new Map();
    const {count, messages} = await checkInbox(io, account, {limit: 5, cache});
    assert.equal(count, 5000);
    assert.deepEqual(messages.map(m => m.order), [5000, 4999, 4998, 4997, 4996]);
    assert.equal(cache.size, 5);
});
