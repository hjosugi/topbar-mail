// Just enough MIME to show an IMAP message: headers and the start of its text.
// No GNOME imports, so node can test it.
import {decode} from './feed.js';

const SNIPPET_CHARS = 2000;
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// One character per byte, so that byte strings can be split with regexps.
function binary(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192)
        out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return out;
}

const bytesOf = text => Uint8Array.from(text, c => c.charCodeAt(0));

function fromCharset(bytes, charset) {
    try {
        return new TextDecoder(charset || 'utf-8').decode(bytes);
    } catch {
        return new TextDecoder().decode(bytes);
    }
}

// Accepts input cut off anywhere, as a partial fetch returns it.
function base64(text) {
    const out = [];
    let bits = 0, length = 0;
    for (const char of text) {
        const value = BASE64.indexOf(char);
        if (value < 0)
            continue;
        bits = ((bits << 6) | value) & 0xffffff;
        length += 6;
        if (length >= 8) {
            length -= 8;
            out.push((bits >> length) & 0xff);
        }
    }
    return Uint8Array.from(out);
}

function quotedPrintable(text) {
    return bytesOf(text.replace(/=\r?\n/g, '')
        .replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
}

export function parseHeaders(text) {
    const headers = {};
    for (const line of text.replace(/\r?\n(?=[ \t])/g, '').split(/\r?\n/)) {
        const match = line.match(/^([!-9;-~]+):\s*(.*)$/);
        if (match)
            headers[match[1].toLowerCase()] = match[2];
    }
    return headers;
}

// RFC 2047 encoded words. Adjacent words of one charset are decoded together,
// since some senders split a character between them.
export function decodeWords(value) {
    let out = '', last = 0, pending = null;
    const flush = () => {
        if (pending)
            out += fromCharset(Uint8Array.from(pending.bytes), pending.charset);
        pending = null;
    };
    for (const match of value.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
        const gap = value.slice(last, match.index);
        const charset = match[1].split('*')[0].toLowerCase();
        const bytes = match[2].toLowerCase() === 'b'
            ? base64(match[3]) : quotedPrintable(match[3].replaceAll('_', ' '));
        const joined = last > 0 && !gap.trim();
        // Each ISO-2022-JP word ends in ASCII, and a decoder that follows the
        // Encoding Standard rejects the two escapes that joining would leave.
        if (joined && pending.charset === charset && !charset.startsWith('iso-2022')) {
            pending.bytes.push(...bytes);
        } else {
            flush();
            if (!joined)
                out += gap;
            pending = {charset, bytes: [...bytes]};
        }
        last = match.index + match[0].length;
    }
    flush();
    return out + value.slice(last);
}

export function senderName(from = '') {
    const match = from.match(/^\s*(.*?)\s*<([^>]*)>/);
    if (!match)
        return decodeWords(from).trim();
    const name = match[1].replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1');
    return decodeWords(name).trim() || match[2];
}

function textParts(headers, body, depth) {
    const type = headers['content-type'] ?? 'text/plain';
    if (/^\s*multipart\//i.test(type)) {
        const boundary = type.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
        if (!boundary || depth > 4)
            return [];
        const parts = binary(body).split(`--${boundary[1] ?? boundary[2]}`).slice(1);
        const end = parts.findIndex(part => part.startsWith('--'));
        return parts.slice(0, end < 0 ? parts.length : end).flatMap(part => {
            const split = part.replace(/^[ \t]*\r?\n/, '').match(/^([\s\S]*?)(?:^|\r?\n)\r?\n([\s\S]*)$/);
            if (!split)
                return [];
            const head = parseHeaders(new TextDecoder().decode(bytesOf(split[1])));
            return textParts(head, bytesOf(split[2]), depth + 1);
        });
    }
    const kind = type.match(/^\s*text\/(plain|html)/i)?.[1].toLowerCase();
    if (!kind)
        return [];
    const encoding = headers['content-transfer-encoding']?.trim().toLowerCase();
    let bytes = body;
    if (encoding === 'base64')
        bytes = base64(binary(body));
    else if (encoding === 'quoted-printable')
        bytes = quotedPrintable(binary(body));
    let text = fromCharset(bytes, type.match(/charset\s*=\s*"?([^";\s]+)/i)?.[1]);
    if (kind === 'html') {
        text = decode(text
            .replace(/<(style|script|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
            .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
            .replace(/<[^>]*(?:>|$)/g, ' '));
    }
    return [{kind, text: text.replace(/\s+/g, ' ').trim()}];
}

// The plain text of a message, or the text of its HTML.
export function snippet(headers, body) {
    const parts = textParts(headers, body, 0).filter(part => part.text);
    const best = parts.find(part => part.kind === 'plain') ?? parts[0];
    return best?.text.slice(0, SNIPPET_CHARS) ?? '';
}
