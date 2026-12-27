import assert from 'node:assert/strict';
import {test} from 'node:test';
import {messagesUrl, parseGraph} from '../extension/graph.js';

const message = webLink => ({
    id: 'm1', subject: 'S', receivedDateTime: '2026-12-26T06:54:00Z', bodyPreview: 'preview', webLink,
    from: {emailAddress: {name: 'Sender', address: 's@example.com'}},
});
const parse = (count, ...value) => parseGraph(JSON.stringify({unreadItemCount: count}), JSON.stringify({value}), 'a@b.c');

test('sorts by a property that comes first in the filter', () => {
    const query = new URL(messagesUrl('https://graph.example/inbox')).searchParams;
    assert.equal(query.get('$orderby'), 'receivedDateTime desc');
    assert.ok(query.get('$filter').startsWith('receivedDateTime '));
    assert.ok(query.get('$filter').includes('isRead eq false'));
});

test('reads count and messages', () => {
    const link = 'https://outlook.office365.com/owa/?ItemID=1';
    const {count, inbox, messages} = parse(12, message(link));
    assert.equal(count, 12);
    assert.equal(inbox, 'https://outlook.office.com/mail/?login_hint=a%40b.c');
    assert.deepEqual(messages, [{
        id: 'm1', order: Date.parse('2026-12-26T06:54:00Z'), subject: 'S', from: 'Sender',
        date: '2026-12-26T06:54:00Z', summary: 'preview', url: link,
    }]);
});

test('personal accounts and foreign links', () => {
    assert.match(parse(1, message('https://outlook.live.com/owa/?ItemID=1')).inbox, /^https:\/\/outlook\.live\.com\//);
    const {inbox, messages} = parse(1, message('https://outlook.office.com.evil.example/'));
    assert.equal(messages[0].url, inbox);
});

test('rejects other responses', () => {
    assert.throws(() => parseGraph('{}', '{"value": []}', 'a@b.c'));
    assert.throws(() => parseGraph('<html>', '{}', 'a@b.c'));
});
