import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeWords, parseHeaders, senderName, snippet} from '../extension/mime.js';

const b64 = text => Buffer.from(text).toString('base64');
const bytes = text => new Uint8Array(Buffer.from(text));
// ISO-2022-JP bytes.
const TEST = Buffer.from('1b24422546253925481b2842', 'hex'); // テスト
const SO = Buffer.from('1b2442253d1b2842', 'hex'); // ソ

test('unfolds headers', () => {
    assert.deepEqual(parseHeaders('Subject: a\r\n b\r\nFrom:x@example.com\r\n\r\n'),
        {subject: 'a b', from: 'x@example.com'});
});

test('decodes encoded words', () => {
    assert.equal(decodeWords(`=?UTF-8?B?${b64('認証')}?= =?utf-8?b?${b64('コード')}?=`), '認証コード');
    assert.equal(decodeWords(`=?ISO-2022-JP?B?${TEST.toString('base64')}?= =?ISO-2022-JP?B?${SO.toString('base64')}?=`), 'テストソ');
    assert.equal(decodeWords('Re: =?utf-8?Q?caf=C3=A9_au_lait?= (2)'), 'Re: café au lait (2)');
    // A character split between two words.
    const all = Buffer.from('あ');
    assert.equal(decodeWords(`=?utf-8?B?${all.subarray(0, 2).toString('base64')}?= =?utf-8?B?${all.subarray(2).toString('base64')}?=`), 'あ');
    assert.equal(decodeWords('plain'), 'plain');
});

test('names the sender', () => {
    assert.equal(senderName(`=?utf-8?B?${b64('山田')}?= <yamada@example.com>`), '山田');
    assert.equal(senderName('"Doe, Jane" <jane@example.com>'), 'Doe, Jane');
    assert.equal(senderName('<a@example.com>'), 'a@example.com');
    assert.equal(senderName('a@example.com'), 'a@example.com');
});

test('reads plain, encoded and cut off bodies', () => {
    assert.equal(snippet({}, bytes('hello\r\n  world')), 'hello world');
    assert.equal(snippet({'content-type': 'text/plain; charset="utf-8"', 'content-transfer-encoding': 'BASE64'},
        bytes(b64('認証コード 123456').slice(0, -2))).startsWith('認証コード 1234'), true);
    assert.equal(snippet({'content-type': 'text/plain; charset=utf-8', 'content-transfer-encoding': 'quoted-printable'},
        bytes('=E3=82=B3=E3=83=BC=\r\n=E3=83=89: 12=\r\n34')), 'コード: 1234');
    assert.equal(snippet({'content-type': 'image/png'}, bytes('x')), '');
});

test('prefers the plain part and falls back to HTML', () => {
    const multipart = parts => bytes(`preamble\r\n${parts.map(p => `--XX\r\n${p}\r\n`).join('')}--XX--\r\n`);
    const html = 'Content-Type: text/html; charset=utf-8\r\n\r\n<head><style>p{}</style></head><p>code&nbsp;<b>111222</b></p>';
    const plain = 'Content-Type: text/plain\r\n\r\nplain 333444';
    const type = {'content-type': 'multipart/alternative; boundary="XX"'};
    assert.equal(snippet(type, multipart([html, plain])), 'plain 333444');
    assert.equal(snippet(type, multipart([html])), 'code 111222');
    // Nested, and cut off inside a tag.
    const nested = `Content-Type: multipart/alternative; boundary=YY\r\n\r\n--YY\r\n${html}<div cla`;
    assert.equal(snippet({'content-type': 'multipart/mixed; boundary=XX'}, bytes(`--XX\r\n${nested}`)), 'code 111222');
});
