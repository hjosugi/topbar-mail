// The text beside the panel icon. No GNOME imports, so node can test it.

export function badge(total, failed) {
    const count = total > 999 ? '999+' : `${total || ''}`;
    return `${count}${failed ? ' !' : ''}`;
}
