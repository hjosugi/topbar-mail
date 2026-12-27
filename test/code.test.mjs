import assert from 'node:assert/strict';
import {test} from 'node:test';
import {findCode} from '../extension/code.js';

const found = [
    ['123456 is your verification code', '', '123456'],
    ['認証コードのお知らせ', '認証コード: 482913 を10分以内に入力してください。', '482913'],
    ['ログインの確認', '確認コードは１２３４５６です', '123456'],
    ['【Example】ワンタイムパスワード', 'いつもご利用ありがとうございます。パスワード 0042 を入力してください。', '0042'],
    ['G-712345 is your Google verification code', '', '712345'],
    ['Your sign-in code', 'Enter 123 456 to continue.', '123456'],
    ['Slack confirmation code: ABC-123', '', 'ABC-123'],
    ['ログインコードをお送りします', 'X7KQ2', 'X7KQ2'],
    ['Your GitHub launch code', 'Here is your code: 93817264', '93817264'],
    ['Security code', 'Use 551234 as your security code. It expires in 2026.', '551234'],
    ['認証コード', '2026年12月27日に発行しました。コード: 667788', '667788'],
    ['Your verification code is 2026', '', '2026'],
    ['二段階認証', 'https://example.com/verify/999999 ではなく 314159 を使います', '314159'],
];

for (const [subject, summary, code] of found) {
    test(`finds ${code} in "${subject}"`, () => assert.equal(findCode(subject, summary), code));
}

const ignored = [
    ['ご注文を承りました', 'ご注文番号 12345678、合計 5000円'],
    ['エラーが発生しました', 'エラーコード 500123'],
    ['認証コードについて', 'お問い合わせは 0120-123-456 まで。受付は 2026/12/27 から。'],
    ['認証コードの設定のお願い', '© 2026 Example Inc.'],
    ['Verify your email', 'Click the button below. Copyright 2026 Example'],
    ['Your verification code', 'It is valid for 600 seconds and costs $12000.'],
    ['セール', 'クーポン SAVE2026 で 3000円引き'],
    ['', ''],
];

for (const [subject, summary] of ignored) {
    test(`offers nothing for "${subject}" / "${summary}"`, () => assert.equal(findCode(subject, summary), null));
}
