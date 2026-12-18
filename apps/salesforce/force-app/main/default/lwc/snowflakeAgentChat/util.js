export const BRIDGE_SOURCE = 'snowflake-agents';
const MAX_FIELDS = 40;
const MAX_VALUE = 500;

export function parseList(csv) {
    return String(csv || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

/** Only trust a message from our iframe's window on the Visualforce origin, speaking our protocol. */
export function isTrustedMessage(ev, vfOrigin, iframeWindow) {
    if (!vfOrigin || !iframeWindow) return false;
    if (ev.origin !== vfOrigin || ev.source !== iframeWindow) return false;
    const d = ev.data;
    return !!d && typeof d === 'object' && d.src === BRIDGE_SOURCE && typeof d.id === 'string' && typeof d.type === 'string';
}

/** Prefer display values; skip nulls and nested objects; cap count and length. */
export function flattenFields(fields, allowed) {
    const out = {};
    let n = 0;
    for (const name of allowed) {
        const f = fields && fields[name];
        if (!f || n >= MAX_FIELDS) continue;
        const v = f.displayValue != null ? f.displayValue : f.value;
        if (v === null || v === undefined || typeof v === 'object') continue;
        out[name] = typeof v === 'string' && v.length > MAX_VALUE ? v.slice(0, MAX_VALUE) : v;
        n += 1;
    }
    return out;
}

/** Wire field names are `Object.Field`; allow-list entries may be given either way. */
export function qualifyFields(objectApiName, names) {
    return names.map((n) => (n.includes('.') ? n : `${objectApiName}.${n}`));
}

export function unqualify(name) {
    const i = name.indexOf('.');
    return i === -1 ? name : name.slice(i + 1);
}

export function reply(id, ok, payload) {
    return ok ? { src: BRIDGE_SOURCE, id, ok: true, data: payload } : { src: BRIDGE_SOURCE, id, ok: false, error: payload };
}

export function errorMessage(e) {
    const b = e && e.body;
    if (b && Array.isArray(b) && b[0] && b[0].message) return b[0].message;
    if (b && b.message) return b.message;
    return (e && e.message) || 'Unexpected error.';
}
