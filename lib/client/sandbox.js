import { buildAllowAttribute } from '@modelcontextprotocol/ext-apps/app-bridge';

if (window.self === window.top) {
  throw new Error('This file is only to be used in an iframe sandbox.');
}

if (!document.referrer) {
  throw new Error('No referrer, cannot validate embedding site.');
}

const EXPECTED_HOST_ORIGIN = window.__MCP_BENCH_HOST_ORIGIN__;
if (!EXPECTED_HOST_ORIGIN || typeof EXPECTED_HOST_ORIGIN !== 'string') {
  throw new Error('Sandbox missing injected host origin.');
}

let referrerOrigin;
try {
  referrerOrigin = new URL(document.referrer).origin;
} catch {
  throw new Error(`Invalid referrer: ${document.referrer}`);
}

if (referrerOrigin !== EXPECTED_HOST_ORIGIN) {
  throw new Error(
    `Embedding origin not allowed: ${referrerOrigin} (expected ${EXPECTED_HOST_ORIGIN})`
  );
}

const OWN_ORIGIN = new URL(window.location.href).origin;

try {
  window.top.alert('If you see this, the sandbox is not setup securely.');
  throw 'FAIL';
} catch (e) {
  if (e === 'FAIL') {
    throw new Error('The sandbox is not setup securely.');
  }
}

const inner = document.createElement('iframe');
inner.style.cssText = 'width:100%; height:100%; border:none;';
inner.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
document.body.appendChild(inner);

const RESOURCE_READY = 'ui/notifications/sandbox-resource-ready';
const RESOURCE_ERROR = 'ui/notifications/sandbox-resource-error';
const PROXY_READY = 'ui/notifications/sandbox-proxy-ready';

function sanitizeCspDomains(domains) {
  if (!domains) return [];
  return domains.filter((d) => {
    if (typeof d !== 'string' || /[;\r\n'" ]/.test(d)) return false;
    return /^(https?|wss?):\/\/(\*\.)?[\w.-]+(?::\d+)?$/i.test(d);
  });
}

/** Match server normalizeCsp / canonicalizeCsp (sanitize then sort). */
function canonicalizeCsp(csp) {
  const o = csp && typeof csp === 'object' ? csp : {};
  const keys = ['resourceDomains', 'connectDomains', 'frameDomains', 'baseUriDomains'];
  const out = {};
  for (const k of keys) {
    const cleaned = sanitizeCspDomains(o[k]);
    if (cleaned.length) out[k] = cleaned.slice().sort();
  }
  return JSON.stringify(out);
}

window.addEventListener('message', (event) => {
  if (event.source === window.parent) {
    if (event.origin !== EXPECTED_HOST_ORIGIN) {
      console.error(
        '[Sandbox] Rejecting message from unexpected origin:',
        event.origin,
        'expected:',
        EXPECTED_HOST_ORIGIN
      );
      return;
    }

    if (event.data?.jsonrpc !== '2.0') {
      return;
    }

    const method = event.data?.method;

    if (method === RESOURCE_READY) {
      const { html, sandbox, permissions, csp } = event.data.params || {};
      const applied = window.__MCP_BENCH_APPLIED_CSP__;
      if (canonicalizeCsp(csp) !== canonicalizeCsp(applied)) {
        const message = 'CSP mismatch: message CSP does not match document CSP header';
        console.error('[Sandbox] Refusing resource-ready:', message, { messageCsp: csp, applied });
        window.parent.postMessage(
          { jsonrpc: '2.0', method: RESOURCE_ERROR, params: { message } },
          EXPECTED_HOST_ORIGIN
        );
        return;
      }
      if (typeof sandbox === 'string') {
        inner.setAttribute('sandbox', sandbox);
      }
      const allowAttribute = buildAllowAttribute(permissions);
      if (allowAttribute) {
        inner.setAttribute('allow', allowAttribute);
      } else {
        inner.removeAttribute('allow');
      }
      if (typeof html === 'string') {
        const doc = inner.contentDocument || inner.contentWindow?.document;
        if (doc) {
          doc.open();
          doc.write(html);
          doc.close();
        } else {
          inner.srcdoc = html;
        }
      }
      return;
    }

    if (typeof method === 'string' && method.startsWith('ui/notifications/sandbox-')) {
      return;
    }

    if (inner.contentWindow) {
      inner.contentWindow.postMessage(event.data, '*');
    }
  } else if (event.source === inner.contentWindow) {
    if (event.origin !== OWN_ORIGIN) {
      console.error(
        '[Sandbox] Rejecting message from inner iframe with unexpected origin:',
        event.origin
      );
      return;
    }
    window.parent.postMessage(event.data, EXPECTED_HOST_ORIGIN);
  }
});

window.parent.postMessage(
  { jsonrpc: '2.0', method: PROXY_READY, params: {} },
  EXPECTED_HOST_ORIGIN
);
