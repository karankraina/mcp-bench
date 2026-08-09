/** Shared MCP Apps host helpers (pure; safe for Node tests). */

export const RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
export const HOST_AVAILABLE_DISPLAY_MODES = ['inline', 'fullscreen', 'pip'];

export const MINIMAL_HOST_STYLE_VARIABLES = {
  '--color-background-primary': 'light-dark(#ffffff, #0f1117)',
  '--color-background-secondary': 'light-dark(#f4f4f5, #1a1d27)',
  '--color-text-primary': 'light-dark(#171717, #e4e6ed)',
  '--color-text-secondary': 'light-dark(#52525b, #8b8fa3)',
  '--color-border-primary': 'light-dark(#e4e4e7, #2e3345)',
  '--font-sans': "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  '--font-mono': "'SF Mono', 'Fira Code', 'Fira Mono', monospace",
  '--border-radius-md': '8px'
};

export function getToolVisibility(tool) {
  return tool?._meta?.ui?.visibility ?? ['model', 'app'];
}

export function isModelVisibleTool(tool) {
  return getToolVisibility(tool).includes('model');
}

export function isAppCallableTool(tool) {
  return getToolVisibility(tool).includes('app');
}

/**
 * Dedicated sandbox origins (_meta.ui.domain) are not implemented.
 * Returns a warning string when domain is set; otherwise null.
 * Callers should warn and continue on the default sandbox origin.
 */
export function domainIgnoredWarning(domain) {
  if (!domain || typeof domain !== 'string') return null;
  return (
    `Ignoring _meta.ui.domain="${domain}"; using default sandbox origin `
    + '(dedicated origins not implemented). CORS/OAuth allowlists for that domain will not match.'
  );
}

export function normalizeDisplayMode(mode) {
  if (mode === 'fullscreen' || mode === 'pip' || mode === 'inline') {
    return mode;
  }
  return 'inline';
}

export function resolveDisplayMode(requested, current, appAvailableModes) {
  const next = normalizeDisplayMode(requested);
  if (Array.isArray(appAvailableModes) && appAvailableModes.length > 0) {
    if (!appAvailableModes.includes(next)) {
      return current || 'inline';
    }
  }
  return next;
}

export function isSafeOpenLinkUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** True if IPv4 address is loopback, private, link-local, or CGNAT. */
function isBlockedIpv4(a, b, c, d) {
  if (![a, b, c, d].every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  return false;
}

function parseIpv4MappedFromIpv6(host) {
  const m = host.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  }
  const hex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
  }
  return null;
}

/** True for localhost, link-local, RFC1918, CGNAT, and IPv4-mapped IPv6 forms. */
export function isBlockedDownloadFetchHost(hostname) {
  if (!hostname || typeof hostname !== 'string') return true;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '0.0.0.0' || host === '::' || host === '::1') {
    return true;
  }
  if (host.includes(':')) {
    if (host === '0:0:0:0:0:0:0:1') return true;
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
    const mapped = parseIpv4MappedFromIpv6(host);
    if (mapped) return isBlockedIpv4(...mapped);
    return false;
  }
  // Dotted quad
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    return isBlockedIpv4(...parts.map(Number));
  }
  // Single-number / shorthand IPv4 (e.g. 2130706433, 127.1)
  if (/^\d+$/.test(host)) {
    const n = Number(host);
    if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) return true;
    return isBlockedIpv4((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  }
  if (parts.length === 2 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    // a.b → a.0.0.b (common browser shorthand)
    return isBlockedIpv4(Number(parts[0]), 0, 0, Number(parts[1]));
  }
  if (parts.length === 3 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    // a.b.c → a.b.0.c
    return isBlockedIpv4(Number(parts[0]), Number(parts[1]), 0, Number(parts[2]));
  }
  return false;
}

/**
 * Validate http(s) URL for host-initiated download fetch.
 * Rejects credentials-in-URL and blocked (private/loopback) hosts.
 */
export function assertSafeDownloadFetchUrl(uri) {
  let u;
  try {
    u = new URL(uri);
  } catch {
    throw new Error(`Invalid download URL: ${uri}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`Download fetch only allows http(s): ${uri}`);
  }
  if (u.username || u.password) {
    throw new Error(`Download URL must not include credentials: ${uri}`);
  }
  if (isBlockedDownloadFetchHost(u.hostname)) {
    throw new Error(`Download fetch blocked for host: ${u.hostname}`);
  }
  return u;
}

export function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeHtmlContent(content) {
  if (content?.text) return content.text;
  if (content?.blob) {
    try {
      return new TextDecoder('utf-8').decode(base64ToUint8Array(content.blob));
    } catch {
      return null;
    }
  }
  return null;
}

export const MAX_UI_HTML_CHARS = 1_500_000;

export function extractUiMeta(content, listingResource) {
  const contentUi = (content?._meta || content?.meta)?.ui;
  const listingUi = (listingResource?._meta || listingResource?.meta)?.ui;
  if (!contentUi && !listingUi) return {};
  const listing = listingUi || {};
  const overlay = contentUi || {};
  const merged = { ...listing, ...overlay };
  // Spec: content-level csp/permissions replace listing when present (no key merge).
  if (contentUi && Object.prototype.hasOwnProperty.call(contentUi, 'csp')) {
    merged.csp = contentUi.csp;
  } else if (listingUi?.csp) {
    merged.csp = listingUi.csp;
  }
  if (contentUi && Object.prototype.hasOwnProperty.call(contentUi, 'permissions')) {
    merged.permissions = contentUi.permissions;
  } else if (listingUi?.permissions) {
    merged.permissions = listingUi.permissions;
  }
  return merged;
}

export function isEmptyModelContextUpdate(params) {
  const noContent = !Array.isArray(params?.content) || params.content.length === 0;
  const structured = params?.structuredContent;
  const noStructured =
    structured == null
    || (typeof structured === 'object' && Object.keys(structured).length === 0);
  return noContent && noStructured;
}

/** Collapse spaces around MIME parameters (display / legacy helpers). */
export function normalizeMimeType(mime) {
  return String(mime || '')
    .replace(/\s*;\s*/g, ';')
    .trim();
}

/**
 * Spec: type text/html with profile=mcp-app. Ignore charset and parameter order.
 */
export function isMcpAppHtmlMime(mime) {
  const parts = String(mime || '')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return false;
  if (parts[0].toLowerCase() !== 'text/html') return false;
  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    if (eq === -1) continue;
    const key = parts[i].slice(0, eq).trim().toLowerCase();
    const value = parts[i]
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key === 'profile' && value === 'mcp-app') return true;
  }
  return false;
}

export function isHtml5Document(html) {
  const s = String(html || '');
  return /<!DOCTYPE\s+html/i.test(s) && /<html[\s>]/i.test(s);
}

export function validateUiResourceContent(resource, expectedUri) {
  if (!resource?.contents?.length) {
    throw new Error('UI resource must return at least one content item');
  }

  let content;
  if (expectedUri) {
    content = resource.contents.find((c) => (c.uri || expectedUri) === expectedUri);
    if (!content) {
      throw new Error(`UI resource URI mismatch; expected ${expectedUri}`);
    }
  } else {
    content =
      (resource.contents.length === 1 ? resource.contents[0] : null)
      || resource.contents.find((c) => String(c.uri || '').startsWith('ui://'));
    if (!content) {
      throw new Error('UI resource must include a ui:// content item');
    }
  }

  if (!isMcpAppHtmlMime(content.mimeType)) {
    throw new Error(
      `Unsupported UI MIME type: ${content.mimeType ?? '(missing)'}; expected text/html;profile=mcp-app`
    );
  }
  const uri = content.uri || expectedUri;
  if (!String(uri || '').startsWith('ui://')) {
    throw new Error(`UI resource URI must use ui:// scheme; got ${uri ?? '(missing)'}`);
  }
  const html = decodeHtmlContent(content);
  if (!html) {
    throw new Error('UI resource has no HTML content');
  }
  if (!isHtml5Document(html)) {
    throw new Error('UI resource must be a valid HTML5 document (DOCTYPE html + <html>)');
  }
  if (html.length > MAX_UI_HTML_CHARS) {
    throw new Error(`UI HTML exceeds ${MAX_UI_HTML_CHARS} characters`);
  }
  return { content, html, uri };
}

export function createJsonRpcError(message, code = -32000) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** Validate ui/update-model-context against advertised text + structuredContent. */
export function assertModelContextUpdateSupported(params) {
  if (params != null && typeof params !== 'object') {
    throw createJsonRpcError('update-model-context params must be an object');
  }
  if (params?.content != null) {
    if (!Array.isArray(params.content)) {
      throw createJsonRpcError('update-model-context.content must be an array');
    }
    if (params.content.some((b) => b?.type !== 'text')) {
      throw createJsonRpcError('Only text content is supported in update-model-context');
    }
  }
  if (
    params?.structuredContent != null
    && (typeof params.structuredContent !== 'object' || Array.isArray(params.structuredContent))
  ) {
    throw createJsonRpcError('update-model-context.structuredContent must be an object');
  }
}

export function isAbortError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.code === 20) return true;
  const msg = String(err.message || err);
  return /operation was aborted|signal is aborted|aborted by the caller/i.test(msg);
}

/** Map a completed tool outcome (including failures) to CallToolResult. */
export function asToolResult(result) {
  if (result != null && typeof result === 'object' && Array.isArray(result.content)) {
    return result;
  }
  if (result == null) {
    return {
      content: [{ type: 'text', text: 'Tool returned no result' }],
      isError: true
    };
  }
  return {
    content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }],
    isError: false
  };
}

export function toolResultFromError(err) {
  return {
    content: [{ type: 'text', text: err?.message || String(err) }],
    isError: true
  };
}

export function sanitizeDownloadFilename(name, fallback = 'download') {
  const raw = String(name || fallback);
  const base = raw.split(/[/\\]/).filter(Boolean).pop() || fallback;
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^\w.\- ()[\]]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || fallback).slice(0, 200);
}

export function filenameFromUri(uri, fallback = 'download') {
  if (!uri) return sanitizeDownloadFilename(fallback, fallback);
  try {
    const path = uri.includes('://') ? new URL(uri).pathname : uri;
    const name = path.split('/').filter(Boolean).pop();
    return sanitizeDownloadFilename(name || fallback, fallback);
  } catch {
    return sanitizeDownloadFilename(fallback, fallback);
  }
}

/**
 * Paginate an MCP list method until nextCursor is exhausted.
 * @param {(method: string, params: object) => Promise<object>} request
 * @param {string} method e.g. 'tools/list'
 * @param {string} collectionKey e.g. 'tools'
 */
export async function listAllPaginated(request, method, collectionKey) {
  const items = [];
  let cursor;
  do {
    const page = await request(method, cursor ? { cursor } : {});
    if (!page) break;
    const batch = page[collectionKey];
    if (Array.isArray(batch)) {
      items.push(...batch);
    }
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export function containerDimsForMode(mode) {
  if (mode === 'pip') return { width: 420, height: 320 };
  if (mode === 'fullscreen') {
    return {
      width: typeof window !== 'undefined' ? window.innerWidth : 800,
      height: typeof window !== 'undefined' ? Math.max(120, window.innerHeight - 44) : 600
    };
  }
  return { maxHeight: 6000 };
}

/** Module-level gate so a new View mount can wait for prior teardown. */
let teardownGate = Promise.resolve();

export function waitForHostTeardownGate() {
  return teardownGate.catch(() => {});
}

export function enqueueHostTeardown(promise) {
  teardownGate = Promise.resolve(promise).catch(() => {});
  return teardownGate;
}
