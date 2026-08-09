import React, { useCallback, useEffect, useRef, useState } from 'react';
import ToolPanel from './components/ToolPanel.jsx';
import PromptPanel from './components/PromptPanel.jsx';
import ResourcePanel from './components/ResourcePanel.jsx';
import ModelContextPanel from './components/ModelContextPanel.jsx';
import {
  createJsonRpcError,
  isEmptyModelContextUpdate,
  listAllPaginated
} from './mcpAppsHostUtils.mjs';

export default function App() {
  const [mcpUrl, setMcpUrl] = useState('');
  const [sandboxUrl, setSandboxUrl] = useState(null);
  const [status, setStatus] = useState('connecting');
  const [tools, setTools] = useState([]);
  const [prompts, setPrompts] = useState([]);
  const [resources, setResources] = useState([]);
  const [serverCapabilities, setServerCapabilities] = useState(null);
  const [activeTab, setActiveTab] = useState('tools');
  const [error, setError] = useState(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [authMode, setAuthMode] = useState(null); // 'oauth' | 'manual' | null
  const [oauthLoading, setOauthLoading] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [appMessages, setAppMessages] = useState([]);
  const [modelContext, setModelContext] = useState(null);
  const eventsRef = useRef(null);
  const toolPanelRef = useRef(null);
  const initGeneration = useRef(0);
  /** Survives Tools↔Context tab switches; cleared on Reconnect. */
  const sessionAllowToolsRef = useRef(new Set());
  /** Latest initialize capabilities for discovery (ref avoids stale SSE closures). */
  const serverCapabilitiesRef = useRef(null);

  useEffect(() => {
    fetchInfo();
    return () => {
      eventsRef.current?.close();
    };
  }, []);

  function openEventStream() {
    eventsRef.current?.close();
    const es = new EventSource('/api/events', { withCredentials: true });
    es.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.method?.startsWith('notifications/')) {
          window.dispatchEvent(
            new CustomEvent('mcp-bench-notification', { detail: payload })
          );
          if (
            payload.method === 'notifications/tools/list_changed'
            || payload.method === 'notifications/resources/list_changed'
            || payload.method === 'notifications/prompts/list_changed'
          ) {
            loadCapabilities().catch(() => {});
          }
        }
      } catch {
        // ignore malformed events
      }
    };
    eventsRef.current = es;
  }

  async function fetchInfo() {
    const res = await fetch('/api/info', { credentials: 'same-origin' });
    const data = await res.json();
    setMcpUrl(data.mcpUrl);
    setSandboxUrl(data.sandboxUrl || null);
    initialize();
  }

  async function mcpRequest(method, params, options = {}) {
    const res = await fetch('/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ method, params }),
      signal: options.signal
    });

    if (res.status === 401) {
      setNeedsAuth(true);
      setStatus('unauthorized');
      await attemptOAuthDiscovery();
      throw createJsonRpcError('MCP server requires authentication', -32001);
    }

    const data = await res.json();
    if (data.error) {
      const message =
        typeof data.error === 'string'
          ? data.error
          : data.error.message || JSON.stringify(data.error);
      const err = new Error(message);
      err.code = data.error?.code;
      throw err;
    }
    return data.result;
  }

  async function attemptOAuthDiscovery() {
    setOauthLoading(true);
    try {
      const res = await fetch('/api/auth/discover', { credentials: 'same-origin' });
      const data = await res.json();

      if (data.supported && data.supportsDCR) {
        setAuthMode('oauth');
      } else {
        setAuthMode('manual');
      }
    } catch {
      setAuthMode('manual');
    } finally {
      setOauthLoading(false);
    }
  }

  async function startOAuthFlow() {
    setOauthLoading(true);
    try {
      const res = await fetch('/api/auth/start', { credentials: 'same-origin' });
      const data = await res.json();
      if (data.authUrl) {
        window.location.href = data.authUrl;
      } else {
        setError(data.error || 'Failed to start OAuth flow');
        setAuthMode('manual');
      }
    } catch (err) {
      setError(err.message);
      setAuthMode('manual');
    } finally {
      setOauthLoading(false);
    }
  }

  async function initialize() {
    const gen = ++initGeneration.current;
    try {
      setStatus('connecting');
      setError(null);
      const initResult = await mcpRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: ['text/html;profile=mcp-app']
            }
          }
        },
        clientInfo: { name: 'mcp-bench', version: '0.0.2' }
      });

      if (gen !== initGeneration.current) return;

      // Spec: only use capabilities negotiated at initialize (lifecycle).
      const caps = initResult?.capabilities || null;
      serverCapabilitiesRef.current = caps;
      setServerCapabilities(caps);

      await mcpRequest('notifications/initialized', {});
      if (gen !== initGeneration.current) return;

      openEventStream();
      setStatus('connected');
      await loadCapabilities();
    } catch (err) {
      if (gen !== initGeneration.current) return;
      if (err?.code === -32001) return;
      setError(err.message);
      setStatus('error');
    }
  }

  async function loadCapabilities() {
    const caps = serverCapabilitiesRef.current || {};
    const errors = [];

    if (caps.tools) {
      try {
        setTools(await listAllPaginated(mcpRequest, 'tools/list', 'tools'));
      } catch (err) {
        errors.push(`tools/list: ${err.message}`);
        setTools([]);
      }
    } else {
      setTools([]);
    }

    if (caps.prompts) {
      try {
        setPrompts(await listAllPaginated(mcpRequest, 'prompts/list', 'prompts'));
      } catch (err) {
        errors.push(`prompts/list: ${err.message}`);
        setPrompts([]);
      }
    } else {
      setPrompts([]);
    }

    if (caps.resources) {
      try {
        setResources(await listAllPaginated(mcpRequest, 'resources/list', 'resources'));
      } catch (err) {
        errors.push(`resources/list: ${err.message}`);
        setResources([]);
      }
    } else {
      setResources([]);
    }

    if (errors.length) {
      setError(errors.join('; '));
    }
  }

  const handleAppMessage = useCallback((payload) => {
    setAppMessages((prev) => [...prev.slice(-49), { at: Date.now(), payload }]);
  }, []);

  const handleUpdateModelContext = useCallback((payload) => {
    setModelContext(isEmptyModelContextUpdate(payload) ? null : payload);
  }, []);

  async function handleLogin() {
    if (!tokenInput.trim()) return;
    const res = await fetch('/api/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ accessToken: tokenInput.trim() })
    });
    if (res.ok) {
      setNeedsAuth(false);
      setAuthMode(null);
      setTokenInput('');
      initialize();
    }
  }

  async function handleReconnect() {
    initGeneration.current += 1;
    eventsRef.current?.close();
    eventsRef.current = null;
    sessionAllowToolsRef.current.clear();
    serverCapabilitiesRef.current = null;
    // Flush-unmount View and await teardown before destroying the MCP session.
    await toolPanelRef.current?.closeViewAsync?.();
    await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' });
    setNeedsAuth(false);
    setAuthMode(null);
    setServerCapabilities(null);
    setTools([]);
    setPrompts([]);
    setResources([]);
    setAppMessages([]);
    setModelContext(null);
    initialize();
  }

  function renderAuthPanel() {
    if (oauthLoading) {
      return (
        <div className="auth-panel">
          <h2>Checking Authentication...</h2>
          <p>Discovering OAuth support on the MCP server...</p>
          <div className="loading-spinner" />
        </div>
      );
    }

    if (authMode === 'oauth') {
      return (
        <div className="auth-panel">
          <h2>Authentication Required</h2>
          <p>This MCP server supports OAuth. Click below to authenticate.</p>
          <button className="btn btn-primary" onClick={startOAuthFlow}>
            Login with OAuth
          </button>
          <div className="auth-divider">
            <span>or</span>
          </div>
          <p className="auth-alt-text">Enter a token manually:</p>
          <div className="auth-form">
            <input
              type="password"
              value={tokenInput}
              onChange={e => setTokenInput(e.target.value)}
              placeholder="Enter access token..."
              onKeyDown={e => e.key === 'Enter' && handleLogin()}
            />
            <button className="btn" onClick={handleLogin}>Submit</button>
          </div>
        </div>
      );
    }

    return (
      <div className="auth-panel">
        <h2>Authentication Required</h2>
        <p>The MCP server requires authentication. Enter a Bearer token:</p>
        <div className="auth-form">
          <input
            type="password"
            value={tokenInput}
            onChange={e => setTokenInput(e.target.value)}
            placeholder="Enter access token..."
            onKeyDown={e => e.key === 'Enter' && handleLogin()}
          />
          <button className="btn btn-primary" onClick={handleLogin}>Login</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="header">
        <h1>MCP Bench</h1>
        <div className="connection-info">
          <span className={`status-dot ${status}`} />
          <span className="url">{mcpUrl}</span>
          <button className="btn btn-sm" onClick={handleReconnect}>Reconnect</button>
        </div>
      </header>

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}

      {needsAuth ? renderAuthPanel() : (
        <main className="main">
          <nav className="tabs">
            <button
              className={`tab ${activeTab === 'tools' ? 'active' : ''}`}
              onClick={() => setActiveTab('tools')}
            >
              Tools ({tools.length})
            </button>
            <button
              className={`tab ${activeTab === 'prompts' ? 'active' : ''}`}
              onClick={() => setActiveTab('prompts')}
            >
              Prompts ({prompts.length})
            </button>
            <button
              className={`tab ${activeTab === 'resources' ? 'active' : ''}`}
              onClick={() => setActiveTab('resources')}
            >
              Resources ({resources.length})
            </button>
            <button
              className={`tab ${activeTab === 'context' ? 'active' : ''}`}
              onClick={() => setActiveTab('context')}
            >
              Context
              {(modelContext || appMessages.length > 0) && (
                <span className="tab-badge">{appMessages.length || '•'}</span>
              )}
            </button>
          </nav>

          <div className="panel">
            {/* Keep Tools/View mounted so switching tabs does not tear down the sandbox bridge.
                height:100% is required so .split-panel can fill .panel and keep overflow-y scroll. */}
            <div
              style={{
                display: activeTab === 'tools' ? 'block' : 'none',
                height: '100%'
              }}
            >
              <ToolPanel
                ref={toolPanelRef}
                tools={tools}
                resources={resources}
                mcpRequest={mcpRequest}
                sandboxUrl={sandboxUrl}
                serverCapabilities={serverCapabilities}
                sessionAllowToolsRef={sessionAllowToolsRef}
                onAppMessage={handleAppMessage}
                onUpdateModelContext={handleUpdateModelContext}
              />
            </div>
            {activeTab === 'prompts' && <PromptPanel prompts={prompts} mcpRequest={mcpRequest} />}
            {activeTab === 'resources' && <ResourcePanel resources={resources} mcpRequest={mcpRequest} />}
            {activeTab === 'context' && (
              <ModelContextPanel
                messages={appMessages}
                modelContext={modelContext}
                onClear={() => {
                  setAppMessages([]);
                  setModelContext(null);
                }}
              />
            )}
          </div>
        </main>
      )}
    </div>
  );
}
