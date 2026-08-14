/**
 * Spec-oriented CSP builder for MCP Apps sandbox (apps.mdx Security Implications).
 * Host MAY further restrict; MUST NOT allow undeclared domains.
 */

const CSP_DOMAIN_KEYS = ['resourceDomains', 'connectDomains', 'frameDomains', 'baseUriDomains'];

function sanitizeCspDomains(domains) {
  if (!domains) return [];
  return domains.filter((d) => {
    if (typeof d !== 'string' || /[;\r\n'" ]/.test(d)) return false;
    // http(s) and ws(s) origins; optional https://*.host / wss://*.host
    return /^(https?|wss?):\/\/(\*\.)?[\w.-]+(?::\d+)?$/i.test(d);
  });
}

/**
 * Sanitize + sort domain lists so stored/applied CSP matches the header policy.
 * @param {object|undefined} csp
 * @returns {object}
 */
function normalizeCsp(csp) {
  const o = csp && typeof csp === 'object' ? csp : {};
  const out = {};
  for (const k of CSP_DOMAIN_KEYS) {
    const cleaned = sanitizeCspDomains(o[k]);
    if (cleaned.length) out[k] = cleaned.slice().sort();
  }
  return out;
}

/**
 * @param {object|undefined} csp - ui.csp from resource metadata
 * @returns {string} Content-Security-Policy header value
 */
function buildCspHeader(csp) {
  const normalized = normalizeCsp(csp);
  const resourceDomains = (normalized.resourceDomains || []).join(' ');
  const connectDomains = (normalized.connectDomains || []).join(' ');
  const frameDomains = (normalized.frameDomains || []).join(' ');
  const baseUriDomains = (normalized.baseUriDomains || []).join(' ');

  const directives = [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline'${resourceDomains ? ` ${resourceDomains}` : ''}`,
    `style-src 'self' 'unsafe-inline'${resourceDomains ? ` ${resourceDomains}` : ''}`,
    // blob: for createObjectURL assets (media, PDF.js fonts/images) — matches ext-apps basic-host
    `img-src 'self' data: blob:${resourceDomains ? ` ${resourceDomains}` : ''}`,
    `font-src 'self' data: blob:${resourceDomains ? ` ${resourceDomains}` : ''}`,
    `media-src 'self' data: blob:${resourceDomains ? ` ${resourceDomains}` : ''}`,
    `worker-src 'self' blob:${resourceDomains ? ` ${resourceDomains}` : ''}`,
    connectDomains ? `connect-src 'self' ${connectDomains}` : "connect-src 'none'",
    frameDomains ? `frame-src ${frameDomains}` : "frame-src 'none'",
    "object-src 'none'",
    baseUriDomains ? `base-uri ${baseUriDomains}` : "base-uri 'self'"
  ];

  return directives.join('; ');
}

/** Stable JSON for comparing declared vs applied CSP objects (post-sanitize). */
function canonicalizeCsp(csp) {
  return JSON.stringify(normalizeCsp(csp));
}

module.exports = { sanitizeCspDomains, normalizeCsp, buildCspHeader, canonicalizeCsp };
