import React, { useState, useEffect } from 'react';
import ToolPanel from './components/ToolPanel.jsx';
import PromptPanel from './components/PromptPanel.jsx';
import ResourcePanel from './components/ResourcePanel.jsx';

export default function App() {
  const [mcpUrl, setMcpUrl] = useState('');
  const [status, setStatus] = useState('connecting');
  const [tools, setTools] = useState([]);
  const [prompts, setPrompts] = useState([]);
  const [resources, setResources] = useState([]);
  const [activeTab, setActiveTab] = useState('tools');
  const [error, setError] = useState(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [authMode, setAuthMode] = useState(null); // 'oauth' | 'manual' | null
  const [oauthLoading, setOauthLoading] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  useEffect(() => {
    fetchInfo();
  }, []);

  async function fetchInfo() {
    const res = await fetch('/api/info', { credentials: 'same-origin' });
    const data = await res.json();
    setMcpUrl(data.mcpUrl);
    initialize();
  }

  async function mcpRequest(method, params) {
    const res = await fetch('/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ method, params })
    });

    if (res.status === 401) {
      setNeedsAuth(true);
      setStatus('unauthorized');
      await attemptOAuthDiscovery();
      return null;
    }

    const data = await res.json();
    if (data.error) {
      throw new Error(data.error.message || JSON.stringify(data.error));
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
    try {
      setStatus('connecting');
      setError(null);
      const initResult = await mcpRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mcp-bench', version: '0.0.1' }
      });

      if (!initResult) return;

      await mcpRequest('notifications/initialized', {});

      setStatus('connected');
      await loadCapabilities();
    } catch (err) {
      setError(err.message);
      setStatus('error');
    }
  }

  async function loadCapabilities() {
    try {
      const [toolsResult, promptsResult, resourcesResult] = await Promise.allSettled([
        mcpRequest('tools/list', {}),
        mcpRequest('prompts/list', {}),
        mcpRequest('resources/list', {})
      ]);

      if (toolsResult.status === 'fulfilled' && toolsResult.value) {
        setTools(toolsResult.value.tools || []);
      }
      if (promptsResult.status === 'fulfilled' && promptsResult.value) {
        setPrompts(promptsResult.value.prompts || []);
      }
      if (resourcesResult.status === 'fulfilled' && resourcesResult.value) {
        setResources(resourcesResult.value.resources || []);
      }
    } catch (err) {
      setError(err.message);
    }
  }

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
    await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' });
    setNeedsAuth(false);
    setAuthMode(null);
    setTools([]);
    setPrompts([]);
    setResources([]);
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
          </nav>

          <div className="panel">
            {activeTab === 'tools' && <ToolPanel tools={tools} mcpRequest={mcpRequest} />}
            {activeTab === 'prompts' && <PromptPanel prompts={prompts} mcpRequest={mcpRequest} />}
            {activeTab === 'resources' && <ResourcePanel resources={resources} mcpRequest={mcpRequest} />}
          </div>
        </main>
      )}
    </div>
  );
}
