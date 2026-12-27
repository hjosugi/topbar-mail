// Microsoft Graph requests and responses. No GNOME imports, so node can test it.

// Graph rejects the sort unless receivedDateTime comes first in the filter.
const QUERY = [
    ['$filter', 'receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false'],
    ['$orderby', 'receivedDateTime desc'],
    ['$select', 'subject,from,receivedDateTime,bodyPreview,webLink'],
    ['$top', '20'],
].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');

const WEB = /^https:\/\/outlook\.(?:office365\.com|office\.com|live\.com|cloud\.microsoft)\//;

export const folderUrl = inbox => `${inbox}?$select=unreadItemCount`;
export const messagesUrl = inbox => `${inbox}/messages?${QUERY}`;

export function webInbox(address, host = 'outlook.office.com') {
    return `https://${host}/mail/?login_hint=${encodeURIComponent(address)}`;
}

export function parseGraph(folder, list, address) {
    const {unreadItemCount} = JSON.parse(folder);
    const {value} = JSON.parse(list);
    if (!Number.isInteger(unreadItemCount) || !Array.isArray(value))
        throw new Error('Microsoft Graph の応答を読めません');
    // Personal accounts live on another host.
    const inbox = webInbox(address, value.some(m => m.webLink?.startsWith('https://outlook.live.com/'))
        ? 'outlook.live.com' : undefined);
    const messages = value.map(m => ({
        id: m.id,
        order: Date.parse(m.receivedDateTime),
        subject: m.subject ?? '',
        from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || '',
        date: m.receivedDateTime,
        summary: m.bodyPreview ?? '',
        url: WEB.test(m.webLink ?? '') ? m.webLink : inbox,
    }));
    return {count: Math.max(unreadItemCount, messages.length), inbox, messages};
}
