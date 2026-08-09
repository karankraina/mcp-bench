import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RESOURCE_MIME_TYPE,
  getToolVisibility,
  isModelVisibleTool,
  isAppCallableTool,
  domainIgnoredWarning,
  resolveDisplayMode,
  isSafeOpenLinkUrl,
  isBlockedDownloadFetchHost,
  assertSafeDownloadFetchUrl,
  extractUiMeta,
  validateUiResourceContent,
  decodeHtmlContent,
  normalizeMimeType,
  isMcpAppHtmlMime,
  isHtml5Document,
  sanitizeDownloadFilename,
  filenameFromUri,
  asToolResult,
  toolResultFromError,
  isAbortError,
  listAllPaginated,
  createJsonRpcError,
  isEmptyModelContextUpdate,
  assertModelContextUpdateSupported,
  MAX_UI_HTML_CHARS
} from '../lib/client/mcpAppsHostUtils.mjs';

describe('visibility', () => {
  it('defaults to model+app when omitted', () => {
    assert.deepEqual(getToolVisibility({}), ['model', 'app']);
    assert.equal(isModelVisibleTool({}), true);
    assert.equal(isAppCallableTool({}), true);
  });

  it('treats model-only as not app-callable', () => {
    const tool = { _meta: { ui: { visibility: ['model'] } } };
    assert.equal(isModelVisibleTool(tool), true);
    assert.equal(isAppCallableTool(tool), false);
  });

  it('hides app-only tools from model/agent lists', () => {
    const tool = { _meta: { ui: { visibility: ['app'] } } };
    assert.equal(isModelVisibleTool(tool), false);
    assert.equal(isAppCallableTool(tool), true);
  });

  it('keeps model+app tools visible and callable', () => {
    const tool = { _meta: { ui: { visibility: ['model', 'app'] } } };
    assert.equal(isModelVisibleTool(tool), true);
    assert.equal(isAppCallableTool(tool), true);
  });
});

describe('domainIgnoredWarning', () => {
  it('returns null when domain is absent', () => {
    assert.equal(domainIgnoredWarning(undefined), null);
    assert.equal(domainIgnoredWarning(null), null);
    assert.equal(domainIgnoredWarning(''), null);
    assert.equal(domainIgnoredWarning(1), null);
  });

  it('returns a warning when domain is set', () => {
    const msg = domainIgnoredWarning('a904794854a047f6.claudemcpcontent.com');
    assert.match(msg, /Ignoring _meta\.ui\.domain=/);
    assert.match(msg, /claudemcpcontent\.com/);
    assert.match(msg, /default sandbox origin/);
  });
});

describe('display mode', () => {
  it('keeps current when app did not declare requested mode', () => {
    assert.equal(
      resolveDisplayMode('pip', 'inline', ['inline', 'fullscreen']),
      'inline'
    );
  });
});

describe('open-link policy', () => {
  it('allows http/https only', () => {
    assert.equal(isSafeOpenLinkUrl('https://example.com/x'), true);
    assert.equal(isSafeOpenLinkUrl('javascript:alert(1)'), false);
  });
});

describe('download fetch policy', () => {
  it('blocks loopback and private hosts', () => {
    assert.equal(isBlockedDownloadFetchHost('localhost'), true);
    assert.equal(isBlockedDownloadFetchHost('127.0.0.1'), true);
    assert.equal(isBlockedDownloadFetchHost('10.0.0.1'), true);
    assert.equal(isBlockedDownloadFetchHost('192.168.1.1'), true);
    assert.equal(isBlockedDownloadFetchHost('169.254.169.254'), true);
    assert.equal(isBlockedDownloadFetchHost('::1'), true);
    assert.equal(isBlockedDownloadFetchHost('example.com'), false);
    assert.equal(isBlockedDownloadFetchHost('8.8.8.8'), false);
  });

  it('blocks IPv4-mapped IPv6, CGNAT, and shorthand IPv4', () => {
    assert.equal(isBlockedDownloadFetchHost('::ffff:127.0.0.1'), true);
    assert.equal(isBlockedDownloadFetchHost('::ffff:7f00:1'), true);
    assert.equal(isBlockedDownloadFetchHost('100.64.0.1'), true);
    assert.equal(isBlockedDownloadFetchHost('2130706433'), true); // 127.0.0.1
    assert.equal(isBlockedDownloadFetchHost('127.1'), true);
    assert.equal(isBlockedDownloadFetchHost('::ffff:8.8.8.8'), false);
  });

  it('assertSafeDownloadFetchUrl rejects credentials and blocked hosts', () => {
    assert.equal(assertSafeDownloadFetchUrl('https://example.com/a.pdf').hostname, 'example.com');
    assert.throws(() => assertSafeDownloadFetchUrl('http://127.0.0.1/x'), /blocked/);
    assert.throws(() => assertSafeDownloadFetchUrl('http://[::ffff:127.0.0.1]/x'), /blocked/);
    assert.throws(() => assertSafeDownloadFetchUrl('https://user:pass@example.com/x'), /credentials/);
    assert.throws(() => assertSafeDownloadFetchUrl('javascript:alert(1)'), /http\(s\)/);
  });
});

describe('MIME / HTML5', () => {
  it('accepts profile=mcp-app with charset and any order', () => {
    assert.equal(isMcpAppHtmlMime('text/html;profile=mcp-app'), true);
    assert.equal(isMcpAppHtmlMime('text/html; profile=mcp-app'), true);
    assert.equal(isMcpAppHtmlMime('text/html;profile=mcp-app;charset=utf-8'), true);
    assert.equal(isMcpAppHtmlMime('text/html; charset=utf-8; profile=mcp-app'), true);
    assert.equal(isMcpAppHtmlMime('text/html'), false);
    assert.equal(isMcpAppHtmlMime('text/html;profile=other'), false);
  });

  it('requires HTML5 doctype + html element', () => {
    assert.equal(isHtml5Document('<!DOCTYPE html><html></html>'), true);
    assert.equal(isHtml5Document('<html></html>'), false);
  });

  it('validateUiResourceContent accepts charset MIME', () => {
    const ok = validateUiResourceContent(
      {
        contents: [
          {
            uri: 'ui://demo/app',
            mimeType: 'text/html; charset=utf-8; profile=mcp-app',
            text: '<!DOCTYPE html><html></html>'
          }
        ]
      },
      'ui://demo/app'
    );
    assert.match(ok.html, /DOCTYPE/);
  });

  it('prefers exact expectedUri over other ui:// items', () => {
    const ok = validateUiResourceContent(
      {
        contents: [
          {
            uri: 'ui://wrong',
            mimeType: RESOURCE_MIME_TYPE,
            text: '<!DOCTYPE html><html>wrong</html>'
          },
          {
            uri: 'ui://right',
            mimeType: RESOURCE_MIME_TYPE,
            text: '<!DOCTYPE html><html>right</html>'
          }
        ]
      },
      'ui://right'
    );
    assert.match(ok.html, /right/);
    assert.equal(ok.uri, 'ui://right');
  });

  it('rejects single content item with wrong URI when expectedUri set', () => {
    assert.throws(
      () =>
        validateUiResourceContent(
          {
            contents: [
              {
                uri: 'ui://other',
                mimeType: RESOURCE_MIME_TYPE,
                text: '<!DOCTYPE html><html>x</html>'
              }
            ]
          },
          'ui://expected'
        ),
      /URI mismatch/
    );
  });

  it('rejects missing ui content and wrong MIME', () => {
    assert.throws(
      () => validateUiResourceContent({ contents: [] }, 'ui://x'),
      /at least one/
    );
    assert.throws(
      () =>
        validateUiResourceContent(
          {
            contents: [
              {
                uri: 'ui://x',
                mimeType: 'text/html',
                text: '<!DOCTYPE html><html></html>'
              }
            ]
          },
          'ui://x'
        ),
      /MIME/
    );
  });

  it('decodes UTF-8 blob HTML', () => {
    const text = '<!DOCTYPE html><html><body>café</body></html>';
    const blob = Buffer.from(text, 'utf8').toString('base64');
    assert.equal(decodeHtmlContent({ blob }), text);
  });

  it('normalizeMimeType still collapses spaces', () => {
    assert.equal(normalizeMimeType('text/html; profile=mcp-app'), RESOURCE_MIME_TYPE);
  });
});

describe('download filename', () => {
  it('sanitizes path segments and control chars', () => {
    assert.equal(sanitizeDownloadFilename('../../etc/passwd'), 'passwd');
    assert.equal(filenameFromUri('ui://x/y/report.json'), 'report.json');
  });
});

describe('tool result vs cancel', () => {
  it('maps null and errors to isError tool results', () => {
    assert.equal(asToolResult(null).isError, true);
    assert.equal(toolResultFromError(new Error('boom')).isError, true);
  });

  it('detects abort errors only', () => {
    const abort = new Error('The operation was aborted');
    abort.name = 'AbortError';
    assert.equal(isAbortError(abort), true);
    assert.equal(isAbortError(new Error('tool failed: user cancelled flow')), false);
  });

  it('createJsonRpcError carries code', () => {
    assert.equal(createJsonRpcError('nope', -32001).code, -32001);
  });
});

describe('pagination helper', () => {
  it('follows nextCursor', async () => {
    const pages = {
      '': { tools: [{ name: 'a' }], nextCursor: '2' },
      '2': { tools: [{ name: 'b' }] }
    };
    const request = async (_m, params = {}) => pages[params.cursor || ''];
    const tools = await listAllPaginated(request, 'tools/list', 'tools');
    assert.deepEqual(tools.map((t) => t.name), ['a', 'b']);
  });
});

describe('ui meta merge', () => {
  it('merges listing CSP under content prefersBorder', () => {
    const content = { _meta: { ui: { prefersBorder: false } } };
    const listing = {
      _meta: {
        ui: {
          prefersBorder: true,
          csp: { connectDomains: ['https://a.example'] },
          permissions: { clipboardWrite: {} }
        }
      }
    };
    const ui = extractUiMeta(content, listing);
    assert.equal(ui.prefersBorder, false);
    assert.deepEqual(ui.csp.connectDomains, ['https://a.example']);
    assert.deepEqual(ui.permissions, { clipboardWrite: {} });
  });

  it('content csp replaces listing csp entirely', () => {
    const content = {
      _meta: { ui: { csp: { connectDomains: ['https://b.example'] } } }
    };
    const listing = {
      _meta: {
        ui: {
          csp: {
            connectDomains: ['https://a.example'],
            resourceDomains: ['https://cdn.example']
          }
        }
      }
    };
    const ui = extractUiMeta(content, listing);
    assert.deepEqual(ui.csp, { connectDomains: ['https://b.example'] });
    assert.equal(ui.csp.resourceDomains, undefined);
  });
});

describe('model context empty update', () => {
  it('treats empty content + structured as clear', () => {
    assert.equal(isEmptyModelContextUpdate({}), true);
    assert.equal(isEmptyModelContextUpdate({ content: [], structuredContent: {} }), true);
    assert.equal(
      isEmptyModelContextUpdate({ content: [{ type: 'text', text: 'x' }] }),
      false
    );
  });

  it('rejects non-text content blocks', () => {
    assert.throws(
      () =>
        assertModelContextUpdateSupported({
          content: [{ type: 'image', data: 'x', mimeType: 'image/png' }]
        }),
      /Only text/
    );
    assert.doesNotThrow(() =>
      assertModelContextUpdateSupported({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { a: 1 }
      })
    );
  });
});

describe('HTML size limit', () => {
  it('rejects oversized HTML', () => {
    const huge = `<!DOCTYPE html><html>${'x'.repeat(MAX_UI_HTML_CHARS)}</html>`;
    assert.throws(
      () =>
        validateUiResourceContent(
          {
            contents: [
              {
                uri: 'ui://x',
                mimeType: RESOURCE_MIME_TYPE,
                text: huge
              }
            ]
          },
          'ui://x'
        ),
      /exceeds/
    );
  });
});
