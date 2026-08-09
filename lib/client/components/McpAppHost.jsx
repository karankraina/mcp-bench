import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AppBridge,
  PostMessageTransport,
  buildAllowAttribute,
  getToolUiResourceUri
} from '@modelcontextprotocol/ext-apps/app-bridge';
import {
  ListToolsRequestSchema,
  ToolListChangedNotificationSchema
} from '@modelcontextprotocol/sdk/types.js';
import {
  HOST_AVAILABLE_DISPLAY_MODES,
  MINIMAL_HOST_STYLE_VARIABLES,
  asToolResult,
  assertModelContextUpdateSupported,
  base64ToUint8Array,
  containerDimsForMode,
  createJsonRpcError,
  domainIgnoredWarning,
  enqueueHostTeardown,
  extractUiMeta,
  filenameFromUri,
  assertSafeDownloadFetchUrl,
  isAbortError,
  isAppCallableTool,
  isSafeOpenLinkUrl,
  listAllPaginated,
  resolveDisplayMode,
  sanitizeDownloadFilename,
  toolResultFromError,
  validateUiResourceContent,
  waitForHostTeardownGate
} from '../mcpAppsHostUtils.mjs';

const HOST_INFO = { name: 'mcp-bench', version: '0.0.2' };

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function handleDownloadContents(contents, request) {
  for (const item of contents || []) {
    if (item.type === 'resource' && item.resource) {
      const res = item.resource;
      const filename = filenameFromUri(res.uri, item.name || 'download');
      if (res.blob) {
        downloadBlob(
          new Blob([base64ToUint8Array(res.blob)], {
            type: res.mimeType || 'application/octet-stream'
          }),
          filename
        );
      } else {
        downloadBlob(
          new Blob([res.text ?? ''], { type: res.mimeType || 'text/plain' }),
          filename
        );
      }
      continue;
    }

    if (item.type === 'resource_link' && item.uri) {
      if (item.uri.startsWith('http://') || item.uri.startsWith('https://')) {
        const safeUrl = assertSafeDownloadFetchUrl(item.uri);
        const res = await fetch(safeUrl.href, {
          redirect: 'error',
          credentials: 'omit'
        });
        if (!res.ok) {
          throw new Error(`Download failed (${res.status}): ${item.uri}`);
        }
        const blob = await res.blob();
        const filename = sanitizeDownloadFilename(
          item.name || filenameFromUri(item.uri, 'download')
        );
        downloadBlob(blob, filename);
        continue;
      }

      const read = await request('resources/read', { uri: item.uri });
      const content = read?.contents?.[0];
      if (!content) {
        throw new Error(`Could not read resource for download: ${item.uri}`);
      }
      const filename = filenameFromUri(content.uri || item.uri, item.name || 'download');
      if (content.blob) {
        downloadBlob(
          new Blob([base64ToUint8Array(content.blob)], {
            type: content.mimeType || item.mimeType || 'application/octet-stream'
          }),
          filename
        );
      } else {
        downloadBlob(
          new Blob([content.text ?? ''], {
            type: content.mimeType || item.mimeType || 'text/plain'
          }),
          filename
        );
      }
    }
  }
}

function detectTheme() {
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

async function registerSandboxCsp(csp) {
  const requested = csp && typeof csp === 'object' ? csp : {};
  const hostOrigin = window.location.origin;
  const res = await fetch('/api/sandbox-csp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ csp: requested, hostOrigin })
  });
  if (!res.ok) {
    throw new Error(`CSP token registration failed (${res.status})`);
  }
  const data = await res.json();
  if (!data?.token) {
    throw new Error('CSP token registration returned no token');
  }
  // Server returns sanitized CSP (same object stored for the header).
  const applied = data.csp && typeof data.csp === 'object' ? data.csp : {};
  return { token: data.token, applied, hostOrigin };
}

export default function McpAppHost({
  sandboxUrl,
  tool,
  tools = [],
  resources = [],
  toolInput,
  resultPromise,
  resourcePromise,
  mcpRequest,
  serverCapabilities,
  /** Host-owned Set of rememberKeys; survives tab switches when lifted to App. */
  sessionAllowToolsRef: sessionAllowToolsRefProp,
  onTeardown,
  onAppMessage,
  onUpdateModelContext,
  onAppToolsChange,
  onAppBridgeChange,
  callRequestId
}) {
  const iframeRef = useRef(null);
  const bridgeRef = useRef(null);
  const mcpRequestRef = useRef(mcpRequest);
  const toolInputRef = useRef(toolInput);
  const resultPromiseRef = useRef(resultPromise);
  const resourcePromiseRef = useRef(resourcePromise);
  const onTeardownRef = useRef(onTeardown);
  const onAppMessageRef = useRef(onAppMessage);
  const onUpdateModelContextRef = useRef(onUpdateModelContext);
  const onAppToolsChangeRef = useRef(onAppToolsChange);
  const onAppBridgeChangeRef = useRef(onAppBridgeChange);
  const toolsRef = useRef(tools);
  const resourcesRef = useRef(resources);
  const serverCapabilitiesRef = useRef(serverCapabilities);
  const appDisplayModesRef = useRef(null);
  const displayModeRef = useRef('inline');
  const requestConsentRef = useRef(null);
  const fallbackSessionAllowRef = useRef(new Set());
  const sessionAllowToolsRef = sessionAllowToolsRefProp || fallbackSessionAllowRef;
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [displayMode, setDisplayMode] = useState('inline');
  const [prefersBorder, setPrefersBorder] = useState(undefined);
  const [consent, setConsent] = useState(null);
  const [alwaysSession, setAlwaysSession] = useState(false);

  mcpRequestRef.current = mcpRequest;
  toolInputRef.current = toolInput;
  resultPromiseRef.current = resultPromise;
  resourcePromiseRef.current = resourcePromise;
  onTeardownRef.current = onTeardown;
  onAppMessageRef.current = onAppMessage;
  onUpdateModelContextRef.current = onUpdateModelContext;
  onAppToolsChangeRef.current = onAppToolsChange;
  onAppBridgeChangeRef.current = onAppBridgeChange;
  toolsRef.current = tools;
  resourcesRef.current = resources;
  serverCapabilitiesRef.current = serverCapabilities;
  displayModeRef.current = displayMode;

  requestConsentRef.current = ({ title, detail, rememberKey }) => {
    if (rememberKey && sessionAllowToolsRef.current.has(rememberKey)) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      setAlwaysSession(false);
      setConsent({ title, detail, rememberKey, resolve });
    });
  };

  function clearIframeSizeStyles() {
    const iframe = iframeRef.current;
    if (!iframe) return;
    // Inline size-changed styles must not stick into fullscreen/pip (they beat CSS width:100%).
    iframe.style.width = '';
    iframe.style.height = '';
    iframe.style.maxWidth = '';
    iframe.style.minWidth = '';
  }

  function applyDisplayMode(mode) {
    const next = resolveDisplayMode(
      mode,
      displayModeRef.current,
      appDisplayModesRef.current
    );
    displayModeRef.current = next;
    setDisplayMode(next);
    if (next === 'fullscreen' || next === 'pip' || next === 'inline') {
      clearIframeSizeStyles();
    }
    const bridge = bridgeRef.current;
    if (bridge) {
      bridge.sendHostContextChange({
        displayMode: next,
        availableDisplayModes: HOST_AVAILABLE_DISPLAY_MODES,
        containerDimensions: containerDimsForMode(next)
      });
    }
    return next;
  }

  function exitOverlayMode() {
    applyDisplayMode('inline');
  }

  const toolName = tool?.name;
  let resourceUri;
  try {
    resourceUri = getToolUiResourceUri(tool);
  } catch {
    resourceUri = null;
  }

  // Layout effect so flushSync(closeView) runs teardown enqueue before Reconnect continues.
  useLayoutEffect(() => {
    if (!resourceUri || !sandboxUrl || !iframeRef.current) return;

    let cancelled = false;
    let resizeObserver = null;
    let themeMql = null;
    let eventsHandler = null;
    const iframe = iframeRef.current;
    const sandboxOrigin = new URL(sandboxUrl).origin;
    const request = (method, params, options) =>
      mcpRequestRef.current(method, params, options);

    async function refreshAppToolsFromBridge(bridge) {
      const collected = [];
      let cursor;
      do {
        const page = await bridge.listTools(cursor ? { cursor } : {});
        collected.push(...(page.tools || []));
        cursor = page.nextCursor;
      } while (cursor);
      onAppToolsChangeRef.current?.(collected);
    }

    async function teardownBridge(bridge, reason) {
      if (!bridge) return;
      try {
        await Promise.race([
          bridge.teardownResource({ reason }),
          new Promise((resolve) => setTimeout(resolve, 2000))
        ]);
      } catch (err) {
        console.warn('[mcp-bench] teardown handshake failed:', reason, err);
      }
      try {
        bridge.close?.();
      } catch {}
    }

    async function run() {
      setStatus('loading');
      setError(null);

      try {
        await waitForHostTeardownGate();
        if (cancelled) return;

        const prefetch = resourcePromiseRef.current;
        const resource = prefetch
          ? await prefetch
          : await request('resources/read', { uri: resourceUri });
        if (cancelled) return;

        const { content, html } = validateUiResourceContent(resource, resourceUri);
        const listingResource = (resourcesRef.current || []).find((r) => r.uri === resourceUri);
        const uiMeta = extractUiMeta(content, listingResource);
        const requestedCsp = uiMeta.csp && typeof uiMeta.csp === 'object' ? uiMeta.csp : {};
        const permissions = uiMeta.permissions;
        setPrefersBorder(uiMeta.prefersBorder);
        const domainWarn = domainIgnoredWarning(uiMeta.domain);
        if (domainWarn) {
          console.warn(`[mcp-bench] ${domainWarn}`);
        }

        // Mint before AppBridge so hostCapabilities.sandbox.csp matches the applied header.
        const registered = await registerSandboxCsp(requestedCsp);
        const appliedCsp = registered.applied;

        const theme = detectTheme();
        const caps = serverCapabilitiesRef.current || {};
        const toolsListChanged = !!(caps.tools?.listChanged);
        const resourcesListChanged = !!(caps.resources?.listChanged);
        const promptsListChanged = !!(caps.prompts?.listChanged);
        const hostCapabilities = {
          openLinks: {},
          downloadFile: {},
          logging: {},
          message: { text: {} },
          updateModelContext: { text: {}, structuredContent: {} },
          sandbox: {
            permissions: permissions || {},
            csp: appliedCsp
          }
        };
        if (caps.tools) {
          hostCapabilities.serverTools = toolsListChanged ? { listChanged: true } : {};
        }
        if (caps.resources) {
          hostCapabilities.serverResources = resourcesListChanged ? { listChanged: true } : {};
        }
        if (caps.prompts) {
          hostCapabilities.serverPrompts = promptsListChanged ? { listChanged: true } : {};
        }

        const bridge = new AppBridge(
          // Client lives server-side (Express session); View↔server is proxied via handlers + SSE.
          null,
          HOST_INFO,
          hostCapabilities,
          {
            hostContext: {
              theme,
              platform: 'web',
              displayMode: 'inline',
              availableDisplayModes: HOST_AVAILABLE_DISPLAY_MODES,
              containerDimensions: { maxHeight: 6000 },
              userAgent: 'mcp-bench',
              locale: typeof navigator !== 'undefined' ? navigator.language : 'en-US',
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              deviceCapabilities: {
                touch: typeof window !== 'undefined' && 'ontouchstart' in window,
                hover: typeof window !== 'undefined'
                  ? window.matchMedia('(hover: hover)').matches
                  : true
              },
              toolInfo: {
                tool,
                ...(callRequestId != null ? { id: callRequestId } : {})
              },
              styles: {
                variables: MINIMAL_HOST_STYLE_VARIABLES
              }
            }
          }
        );
        bridgeRef.current = bridge;
        onAppBridgeChangeRef.current?.(bridge);

        if (caps.tools) {
          bridge.setRequestHandler(ListToolsRequestSchema, async (req, extra) => {
            const page = await request(
              'tools/list',
              req.params || {},
              { signal: extra?.signal }
            );
            return {
              ...page,
              tools: (page.tools || []).filter(isAppCallableTool)
            };
          });
        }

        bridge.oncalltool = async (params, extra) => {
          console.info('[mcp-bench] view tools/call', params.name);
          const allowed = await requestConsentRef.current?.({
            title: `Allow tool call: ${params.name}?`,
            detail: JSON.stringify(params.arguments || {}, null, 2),
            rememberKey: `tool:${params.name}`
          });
          if (!allowed) {
            throw createJsonRpcError(`User denied tools/call for "${params.name}"`);
          }
          const allTools = await listAllPaginated(
            (method, p) => request(method, p, { signal: extra?.signal }),
            'tools/list',
            'tools'
          );
          const listed = allTools.find((t) => t.name === params.name);
          if (!listed || !isAppCallableTool(listed)) {
            throw createJsonRpcError(
              `Tool "${params.name}" is not callable by apps (unknown or visibility lacks "app")`
            );
          }
          return request(
            'tools/call',
            { name: params.name, arguments: params.arguments || {} },
            { signal: extra?.signal }
          );
        };

        if (caps.resources) {
          bridge.onreadresource = async (params, extra) => {
            const allowed = await requestConsentRef.current?.({
              title: 'Allow resource read?',
              detail: params.uri,
              rememberKey: 'resource-read'
            });
            if (!allowed) {
              throw createJsonRpcError(`User denied resources/read for "${params.uri}"`);
            }
            return request('resources/read', { uri: params.uri }, { signal: extra?.signal });
          };

          bridge.onlistresources = async (params, extra) => {
            return request('resources/list', params || {}, { signal: extra?.signal });
          };

          bridge.onlistresourcetemplates = async (params, extra) => {
            return request(
              'resources/templates/list',
              params || {},
              { signal: extra?.signal }
            );
          };
        }

        if (caps.prompts) {
          bridge.onlistprompts = async (params, extra) => {
            return request('prompts/list', params || {}, { signal: extra?.signal });
          };
        }

        bridge.onopenlink = async ({ url }) => {
          if (!isSafeOpenLinkUrl(url)) {
            throw createJsonRpcError('Only http: and https: URLs may be opened');
          }
          const allowed = await requestConsentRef.current?.({
            title: 'Open link in new tab?',
            detail: url,
            rememberKey: 'open-link'
          });
          // Soft deny (isError) — matches downloadFile / ext-apps result schema / Claude.
          if (!allowed) {
            return { isError: true };
          }
          window.open(url, '_blank', 'noopener,noreferrer');
          return {};
        };

        bridge.ondownloadfile = async ({ contents }) => {
          try {
            const previewName = sanitizeDownloadFilename(
              contents?.[0]?.name
                || filenameFromUri(contents?.[0]?.resource?.uri || contents?.[0]?.uri, 'download')
            );
            const allowed = await requestConsentRef.current?.({
              title: `Download "${previewName}"?`,
              detail: previewName,
              rememberKey: 'download'
            });
            if (!allowed) {
              return { isError: true };
            }
            await handleDownloadContents(contents, request);
            return {};
          } catch (err) {
            console.error('[mcp-bench] download failed:', err);
            return { isError: true };
          }
        };

        bridge.onmessage = async (params) => {
          if (params?.role !== 'user') {
            throw createJsonRpcError('message.role must be "user"');
          }
          if (
            !Array.isArray(params.content)
            || params.content.length === 0
            || params.content.some((b) => b?.type !== 'text')
          ) {
            throw createJsonRpcError('Only text content is supported');
          }
          onAppMessageRef.current?.(params);
          return {};
        };

        bridge.onupdatemodelcontext = async (params) => {
          assertModelContextUpdateSupported(params);
          onUpdateModelContextRef.current?.(params);
          return {};
        };

        bridge.onloggingmessage = (params) => {
          console.info('[mcp-bench app log]', params);
        };

        bridge.onrequestteardown = async () => {
          const current = bridgeRef.current;
          bridgeRef.current = null;
          await teardownBridge(current, 'app-requested');
          iframe.removeAttribute('src');
          onAppToolsChangeRef.current?.(null);
          onAppBridgeChangeRef.current?.(null);
          onTeardownRef.current?.();
        };

        bridge.onsizechange = ({ height }) => {
          // Spec: apply size-changed for flexible (inline) modes.
          // Host keeps width at 100% (CSS) — locking iframe width to View
          // innerWidth creates a shrink feedback loop that never grows back.
          if (displayModeRef.current !== 'inline') return;
          iframe.style.width = '';
          iframe.style.maxWidth = '';
          iframe.style.minWidth = '';
          if (height != null) {
            iframe.style.height = `${Math.max(height, 120)}px`;
          }
        };

        bridge.onrequestdisplaymode = async ({ mode }) => {
          return { mode: applyDisplayMode(mode) };
        };

        eventsHandler = (event) => {
          const detail = event.detail;
          if (!detail || bridgeRef.current !== bridge) return;
          if (detail.method === 'notifications/tools/list_changed' && toolsListChanged) {
            bridge.sendToolListChanged(detail.params || {});
          } else if (detail.method === 'notifications/resources/list_changed' && resourcesListChanged) {
            bridge.sendResourceListChanged(detail.params || {});
          } else if (detail.method === 'notifications/prompts/list_changed' && promptsListChanged) {
            bridge.sendPromptListChanged(detail.params || {});
          }
        };
        window.addEventListener('mcp-bench-notification', eventsHandler);

        const sandboxReady = new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            window.removeEventListener('message', listener);
            reject(new Error('Sandbox proxy timed out'));
          }, 15000);

          function listener(event) {
            if (event.source !== iframe.contentWindow) return;
            if (event.origin !== sandboxOrigin) return;
            if (
              event.data?.jsonrpc !== '2.0'
              || event.data?.method !== 'ui/notifications/sandbox-proxy-ready'
            ) {
              return;
            }
            clearTimeout(timeout);
            window.removeEventListener('message', listener);
            resolve();
          }
          window.addEventListener('message', listener);
        });

        // Outer + inner iframes both need allow= so Permissions Policy can delegate (clipboard, etc.).
        iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
        const allowAttribute = buildAllowAttribute(permissions);
        if (allowAttribute) {
          iframe.setAttribute('allow', allowAttribute);
        } else {
          iframe.removeAttribute('allow');
        }

        const sandboxSrc = new URL(sandboxUrl);
        sandboxSrc.searchParams.set('cspToken', registered.token);
        sandboxSrc.searchParams.set('hostOrigin', registered.hostOrigin);
        iframe.src = sandboxSrc.href;

        await sandboxReady;
        if (cancelled) return;

        const RESOURCE_ERROR = 'ui/notifications/sandbox-resource-error';
        const initialized = new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            window.removeEventListener('message', onSandboxError);
            reject(new Error('View ui/initialize timed out'));
          }, 15000);

          function onSandboxError(event) {
            if (event.source !== iframe.contentWindow) return;
            if (event.origin !== sandboxOrigin) return;
            if (event.data?.jsonrpc !== '2.0' || event.data?.method !== RESOURCE_ERROR) {
              return;
            }
            clearTimeout(timeout);
            window.removeEventListener('message', onSandboxError);
            reject(new Error(event.data.params?.message || 'Sandbox resource error'));
          }

          window.addEventListener('message', onSandboxError);
          bridge.oninitialized = () => {
            clearTimeout(timeout);
            window.removeEventListener('message', onSandboxError);
            resolve();
          };
        });

        await bridge.connect(
          new PostMessageTransport(iframe.contentWindow, iframe.contentWindow)
        );

        await bridge.sendSandboxResourceReady({ html, csp: appliedCsp, permissions });
        await initialized;
        if (cancelled) return;

        const appCaps = bridge.getAppCapabilities?.();
        appDisplayModesRef.current = appCaps?.availableDisplayModes || null;

        if (appCaps?.tools) {
          try {
            if (!cancelled) await refreshAppToolsFromBridge(bridge);
            bridge.setNotificationHandler(ToolListChangedNotificationSchema, () => {
              if (bridgeRef.current === bridge) {
                refreshAppToolsFromBridge(bridge).catch((err) => {
                  console.warn('[mcp-bench] app tools refresh failed:', err);
                });
              }
            });
          } catch (err) {
            console.warn('[mcp-bench] app tools/list failed:', err);
            onAppToolsChangeRef.current?.([]);
          }
        } else {
          onAppToolsChangeRef.current?.(null);
        }

        await bridge.sendToolInput({ arguments: toolInputRef.current || {} });

        const pending = resultPromiseRef.current;
        if (pending && typeof pending.then === 'function') {
          try {
            const result = await pending;
            if (!cancelled && bridgeRef.current === bridge) {
              await bridge.sendToolResult(asToolResult(result));
            }
          } catch (err) {
            if (!cancelled && bridgeRef.current === bridge) {
              if (isAbortError(err)) {
                await bridge.sendToolCancelled({
                  reason: err?.message || 'Cancelled'
                });
              } else {
                await bridge.sendToolResult(toolResultFromError(err));
              }
            }
          }
        }

        if (typeof window !== 'undefined' && window.matchMedia) {
          themeMql = window.matchMedia('(prefers-color-scheme: light)');
          const onTheme = () => {
            if (bridgeRef.current === bridge) {
              bridge.sendHostContextChange({ theme: detectTheme() });
            }
          };
          themeMql.addEventListener?.('change', onTheme);
          themeMql._onTheme = onTheme;
        }

        // Inline: report measured width + maxHeight (flexible height). Overlay modes use fixed dims.
        resizeObserver = new ResizeObserver(([entry]) => {
          const width = Math.round(entry.contentRect.width);
          if (width > 0 && bridgeRef.current === bridge) {
            if (displayModeRef.current === 'inline') {
              bridge.sendHostContextChange({
                containerDimensions: { width, maxHeight: 6000 }
              });
            } else {
              bridge.sendHostContextChange({
                containerDimensions: containerDimsForMode(displayModeRef.current)
              });
            }
          }
        });
        resizeObserver.observe(iframe);

        if (!cancelled) setStatus('ready');
      } catch (err) {
        if (!cancelled) {
          setError(err.message || String(err));
          setStatus('error');
        }
      }
    }

    run();

    return () => {
      cancelled = true;
      setDisplayMode('inline');
      displayModeRef.current = 'inline';
      setConsent((prev) => {
        prev?.resolve?.(false);
        return null;
      });
      if (eventsHandler) {
        window.removeEventListener('mcp-bench-notification', eventsHandler);
      }
      if (resizeObserver) resizeObserver.disconnect();
      if (themeMql?._onTheme) {
        themeMql.removeEventListener?.('change', themeMql._onTheme);
      }
      const bridge = bridgeRef.current;
      bridgeRef.current = null;
      onAppToolsChangeRef.current?.(null);
      onAppBridgeChangeRef.current?.(null);
      const clear = () => {
        iframe.removeAttribute('src');
      };
      if (bridge) {
        const teardownPromise = teardownBridge(bridge, 'host-unmount').finally(clear);
        enqueueHostTeardown(teardownPromise);
      } else {
        clear();
      }
    };
  }, [sandboxUrl, toolName, resourceUri, callRequestId]);

  useEffect(() => {
    if (displayMode === 'inline') return undefined;

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        exitOverlayMode();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayMode]);

  const isFullscreen = displayMode === 'fullscreen';
  const isPip = displayMode === 'pip';
  const isOverlay = isFullscreen || isPip;
  const borderClass =
    prefersBorder === false ? ' no-border' : prefersBorder === true ? ' with-border' : '';

  return (
    <>
      {isPip && <div className="mcp-app-pip-spacer" aria-hidden="true" />}
      <div
        className={`mcp-app-host ${status}${isFullscreen ? ' fullscreen' : ''}${isPip ? ' pip' : ''}${borderClass}`}
      >
        <div className="mcp-app-host-header">
          <span className="mcp-app-badge">MCP App</span>
          {status === 'loading' && <span className="mcp-app-status">Loading UI…</span>}
          {status === 'error' && <span className="mcp-app-status error">{error}</span>}
          {status === 'ready' && !isOverlay && (
            <span className="mcp-app-status">{resourceUri}</span>
          )}
          {isFullscreen && (
            <span className="mcp-app-status">Fullscreen — press Esc to exit</span>
          )}
          {isPip && (
            <span className="mcp-app-status">Picture-in-picture — press Esc to exit</span>
          )}
          <div className="mcp-app-host-actions">
            {status === 'ready' && (
              <button
                type="button"
                className="btn btn-sm"
                title="Send ui/notifications/tool-cancelled to the View (conformance)"
                onClick={() => {
                  const bridge = bridgeRef.current;
                  if (!bridge) return;
                  bridge.sendToolCancelled({ reason: 'user-cancelled' }).catch((err) => {
                    console.warn('[mcp-bench] sendToolCancelled failed:', err);
                  });
                }}
              >
                Cancel tool
              </button>
            )}
            {isOverlay && (
              <button type="button" className="btn btn-sm" onClick={exitOverlayMode}>
                {isPip ? 'Exit PiP' : 'Exit fullscreen'}
              </button>
            )}
          </div>
        </div>
        <iframe
          ref={iframeRef}
          title={`MCP App: ${toolName || 'view'}`}
          className="mcp-app-frame"
        />
      </div>
      {consent && (
        <div
          className="mcp-app-consent-backdrop"
          role="presentation"
          onClick={() => {
            consent.resolve(false);
            setConsent(null);
          }}
        >
          <div
            className="mcp-app-consent"
            role="dialog"
            aria-modal="true"
            aria-label="App permission request"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mcp-app-consent-title">{consent.title}</div>
            <pre className="mcp-app-consent-detail">{consent.detail}</pre>
            {consent.rememberKey && (
              <label className="mcp-app-consent-always">
                <input
                  type="checkbox"
                  checked={alwaysSession}
                  onChange={(e) => setAlwaysSession(e.target.checked)}
                />
                Always allow for this session
              </label>
            )}
            <div className="mcp-app-consent-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  consent.resolve(false);
                  setConsent(null);
                }}
              >
                Deny
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  if (alwaysSession && consent.rememberKey) {
                    sessionAllowToolsRef.current.add(consent.rememberKey);
                  }
                  consent.resolve(true);
                  setConsent(null);
                }}
              >
                Allow
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
