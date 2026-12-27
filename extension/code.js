// Finds a one-time code in a mail's subject or summary. No GNOME imports, so
// node can test it.

// A number alone means nothing: one of these has to be near it.
const KEYWORDS = new RegExp([
    '認証(?:用の?)?(?:コード|番号|キー)',
    '(?:確認|検証)(?:用の?)?コード',
    'ワンタイム\\s*(?:パスワード|パスコード|コード|キー)',
    '(?:ログイン|サインイン|セキュリティ)\\s*(?:用の?)?コード',
    'パスコード',
    '(?:2|二)段階認証',
    '(?:verification|security|confirmation|authentication|log-?in|sign-?in|access|one[- ]time)\\s*(?:code|password|passcode|pin)\\b',
    '\\bpasscode\\b',
    '\\bOTP\\b',
    '\\byour\\b[^.\\n]{0,30}?\\bcode\\b',
    '\\bcode\\s+(?:is\\b|to (?:sign|log) ?in|to verify)',
].join('|'), 'gi');

// 123456, 123 456, 123-456 or G-123456. Not a part of a date, price, phone
// number or longer word.
const DIGITS = /(?<![\w.,:/=#$¥€£+-])(?<!(?:©|\(c\))\s*)(?:[A-Z]-)?(\d{3}[ -]\d{3}|\d{4,8})(?![\w-]|[.,:/]\d)(?!\s*(?:年|月|日|円|分|秒|時間|文字|名|件|%|minutes?\b|seconds?\b))/g;
// Capitals mixed with digits, such as X7KQ2 or ABC-123.
const MIXED = /(?<![\w.,:/=#@-])(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])([A-Z0-9]{5,10}|[A-Z0-9]{3}-[A-Z0-9]{3})(?![\w@-]|[./]\w)/g;

const spans = (text, pattern) => [...text.matchAll(pattern)].map(match => ({
    value: match[1] ?? match[0],
    start: match.index,
    end: match.index + match[0].length,
}));

export function findCode(subject, summary = '') {
    // NFKC turns full-width digits into ASCII ones.
    const text = `${subject}\n${summary}`.normalize('NFKC')
        .replace(/https?:\/\/[!-~]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ');
    const keywords = spans(text, KEYWORDS);
    let best = null;
    for (const [pattern, reach] of [[DIGITS, 200], [MIXED, 60]]) {
        for (const code of spans(text, pattern)) {
            for (const keyword of keywords) {
                const after = code.start >= keyword.end;
                const gap = after ? code.start - keyword.end : keyword.start - code.end;
                // A year passes only when it follows the keyword closely.
                if (/^(?:19|20)\d\d$/.test(code.value) && !(after && gap <= 6))
                    continue;
                const score = gap + (after ? 0 : 10);
                if (gap >= 0 && gap <= reach && (!best || score < best.score))
                    best = {value: code.value, score};
            }
        }
    }
    if (!best)
        return null;
    return /^\d{3}[ -]\d{3}$/.test(best.value) ? best.value.replace(/[ -]/, '') : best.value;
}
