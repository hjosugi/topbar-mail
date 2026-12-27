// Gmail Atom feed parser. No GNOME imports, so node can test it.

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};

export function decode(text) {
    return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name) => {
        if (name[0] !== '#')
            return ENTITIES[name] ?? whole;
        const hex = name[1].toLowerCase() === 'x';
        const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
}

function text(xml, tag) {
    const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    return match ? decode(match[1]).trim() : '';
}

export function parseFeed(xml) {
    if (!xml.includes('<feed'))
        throw new Error('Atom フィードではない応答です');
    const messages = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, entry]) => ({
        id: text(entry, 'id'),
        subject: text(entry, 'title'),
        from: text(entry, 'name') || text(entry, 'email'),
        date: text(entry, 'issued'),
        summary: text(entry, 'summary'),
        link: decode(entry.match(/<link[^>]*\shref="([^"]*)"/)?.[1] ?? ''),
    }));
    const count = Number(text(xml, 'fullcount'));
    return {count: Number.isFinite(count) ? Math.max(count, messages.length) : messages.length, messages};
}

export function inboxUrl(address) {
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}`;
}

// The feed links carry no account, so the browser would open the first one.
export function messageUrl(link, address) {
    if (!link.startsWith('https://mail.google.com/mail'))
        return inboxUrl(address);
    return `${link}${link.includes('?') ? '&' : '?'}authuser=${encodeURIComponent(address)}`;
}
