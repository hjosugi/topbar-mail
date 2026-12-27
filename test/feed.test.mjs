import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inboxUrl, messageUrl, parseFeed} from '../extension/feed.js';

const XML = `<?xml version="1.0"?><feed xmlns="http://purl.org/atom/ns#"><title>Inbox</title>
<fullcount>42</fullcount><entry><title>A &amp; B &#x3042;</title><summary>s</summary>
<link rel="alternate" href="https://mail.google.com/mail?account_id=x&amp;message_id=1" type="text/html"/>
<issued>2026-12-26T06:54:00Z</issued><id>tag:1</id>
<author><name>GitHub</name><email>noreply@example.com</email></author></entry></feed>`;

test('reads count and entries', () => {
    const {count, messages} = parseFeed(XML);
    assert.equal(count, 42);
    assert.deepEqual(messages, [{
        id: 'tag:1', subject: 'A & B あ', from: 'GitHub', date: '2026-12-26T06:54:00Z', summary: 's',
        link: 'https://mail.google.com/mail?account_id=x&message_id=1',
    }]);
});

test('empty inbox', () => {
    assert.deepEqual(parseFeed('<feed><fullcount>0</fullcount></feed>'), {count: 0, messages: []});
});

test('rejects non-feed responses', () => {
    assert.throws(() => parseFeed('<html>Unauthorized</html>'));
});

test('links select the account', () => {
    assert.equal(messageUrl('https://mail.google.com/mail?m=1', 'a@b.c'), 'https://mail.google.com/mail?m=1&authuser=a%40b.c');
    assert.equal(messageUrl('https://evil.example/', 'a@b.c'), inboxUrl('a@b.c'));
});
