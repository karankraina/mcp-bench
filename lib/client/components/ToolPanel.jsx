import React, {
  forwardRef,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react';
import { flushSync } from 'react-dom';
import {
  getToolUiResourceUri,
  isToolVisibilityAppOnly
} from '@modelcontextprotocol/ext-apps/app-bridge';
import ResultView from './ResultView.jsx';
import McpAppHost from './McpAppHost.jsx';
import { isModelVisibleTool, waitForHostTeardownGate } from '../mcpAppsHostUtils.mjs';

const ToolPanel = forwardRef(function ToolPanel({
  tools,
  resources = [],
  mcpRequest,
  sandboxUrl,
  serverCapabilities,
  sessionAllowToolsRef,
  onAppMessage,
  onUpdateModelContext
}, ref) {
  const [selected, setSelected] = useState(null);
  const [params, setParams] = useState({});
  const [lastArgs, setLastArgs] = useState({});
  const [result, setResult] = useState(null);
  const [resultPromise, setResultPromise] = useState(null);
  const [resourcePromise, setResourcePromise] = useState(null);
  const [loading, setLoading] = useState(false);
  const [toolFilter, setToolFilter] = useState('model'); // 'model' | 'all' | 'app'
  const [showApp, setShowApp] = useState(false);
  const [appSessionKey, setAppSessionKey] = useState(0);
  const [appTools, setAppTools] = useState([]);
  const [appBridge, setAppBridge] = useState(null);
  const [selectedAppTool, setSelectedAppTool] = useState(null);
  /** Server tool that owns the open View — kept while browsing App tools. */
  const [viewHostTool, setViewHostTool] = useState(null);
  const [callRequestId, setCallRequestId] = useState(null);
  const abortRef = useRef(null);

  const modelTools = useMemo(
    () => tools.filter((tool) => isModelVisibleTool(tool)),
    [tools]
  );

  const listedTools =
    toolFilter === 'all'
      ? tools
      : toolFilter === 'app'
        ? []
        : modelTools;

  function safeUiUri(tool) {
    if (!tool) return undefined;
    try {
      return getToolUiResourceUri(tool);
    } catch {
      return undefined;
    }
  }

  const uiResourceUri = safeUiUri(selected);
  const viewHostUiUri = safeUiUri(viewHostTool);
  const hostExecutable = selected ? isModelVisibleTool(selected) : false;

  function closeView() {
    setShowApp(false);
    setViewHostTool(null);
    setAppTools([]);
    setAppBridge(null);
    setSelectedAppTool(null);
    setResultPromise(null);
    setResourcePromise(null);
  }

  useImperativeHandle(ref, () => ({
    /** Synchronously unmount View (if open), then await teardown handshake. */
    async closeViewAsync() {
      flushSync(() => {
        closeView();
      });
      await waitForHostTeardownGate();
    }
  }), []);

  function selectTool(tool) {
    setSelected(tool);
    setSelectedAppTool(null);
    setResult(null);
    setResultPromise(null);
    setLastArgs({});
    closeView();
    const initial = {};
    if (tool.inputSchema?.properties) {
      for (const key of Object.keys(tool.inputSchema.properties)) {
        initial[key] = '';
      }
    }
    setParams(initial);
  }

  function selectAppTool(tool) {
    setSelectedAppTool(tool);
    setResult(null);
    setLastArgs({});
    // Keep viewHostTool / showApp — switching App tools must not unmount the View
    const initial = {};
    if (tool.inputSchema?.properties) {
      for (const key of Object.keys(tool.inputSchema.properties)) {
        initial[key] = '';
      }
    }
    setParams(initial);
  }

  function buildArgs() {
    const args = {};
    for (const [key, val] of Object.entries(params)) {
      if (val !== '') {
        try {
          args[key] = JSON.parse(val);
        } catch {
          args[key] = val;
        }
      }
    }
    // Model context stays host-side (Context tab); never mutate tools/call arguments.
    return args;
  }

  function cancelExecution() {
    abortRef.current?.abort();
  }

  async function executeTool() {
    if (!selected) return;
    if (!isModelVisibleTool(selected)) {
      setResult({
        ok: false,
        error: 'This tool is app-only (visibility lacks "model"). Call it from an MCP App view, not the host tool list.'
      });
      return;
    }

    setLoading(true);
    setResult(null);

    const args = buildArgs();
    setLastArgs(args);
    // Proxy does not expose SDK JSON-RPC id — synthesize a stable host-side call id.
    const hostCallId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `bench-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setCallRequestId(hostCallId);

    const controller = new AbortController();
    abortRef.current = controller;

    const uri = safeUiUri(selected);
    const callPromise = mcpRequest(
      'tools/call',
      { name: selected.name, arguments: args },
      { signal: controller.signal }
    );

    if (uri && sandboxUrl) {
      setResultPromise(callPromise);
      setResourcePromise(
        mcpRequest('resources/read', { uri }, { signal: controller.signal })
      );
      setViewHostTool(selected);
      setShowApp(true);
      setAppSessionKey((k) => k + 1);
    }

    try {
      const res = await callPromise;
      setResult({ ok: true, data: res });
    } catch (err) {
      const aborted =
        controller.signal.aborted
        || err?.name === 'AbortError'
        || /aborted|abort/i.test(String(err?.message || ''));
      setResult({
        ok: false,
        error: aborted ? (err.message || 'Cancelled') : err.message
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  }

  async function executeAppTool() {
    if (!selectedAppTool || !appBridge) return;
    setLoading(true);
    setResult(null);
    const args = buildArgs();
    setLastArgs(args);
    try {
      const res = await appBridge.callTool({
        name: selectedAppTool.name,
        arguments: args
      });
      setResult({ ok: true, data: res });
    } catch (err) {
      setResult({ ok: false, error: err.message });
    } finally {
      setLoading(false);
    }
  }

  if (tools.length === 0 && appTools.length === 0) {
    return <div className="empty">No tools available from this MCP server.</div>;
  }

  const detailTool = toolFilter === 'app' ? selectedAppTool : selected;
  const detailIsApp = toolFilter === 'app';

  return (
    <div className="split-panel">
      <aside className="list-panel">
        <div className="tool-filter-tabs">
          <button
            className={`tool-filter-tab ${toolFilter === 'model' ? 'active' : ''}`}
            onClick={() => setToolFilter('model')}
          >
            Tools ({modelTools.length})
          </button>
          <button
            className={`tool-filter-tab ${toolFilter === 'all' ? 'active' : ''}`}
            onClick={() => setToolFilter('all')}
            title="Debug view: includes app-only tools (host Execute blocked)"
          >
            All tools ({tools.length})
          </button>
          <button
            className={`tool-filter-tab ${toolFilter === 'app' ? 'active' : ''}`}
            onClick={() => setToolFilter('app')}
            title="Tools exposed by the open MCP App (draft MVP)"
            disabled={appTools.length === 0 && !showApp}
          >
            App tools ({appTools.length})
          </button>
        </div>
        {toolFilter === 'all' && (
          <p className="tool-filter-hint">
            Debug view. App-only tools cannot be executed from the host; use an MCP App.
          </p>
        )}
        {toolFilter === 'app' && (
          <p className="tool-filter-hint">
            Tools advertised by the open View via <code>appCapabilities.tools</code>.
          </p>
        )}
        <ul className="item-list">
          {toolFilter === 'app' ? (
            appTools.length === 0 ? (
              <li className="item muted">Open an MCP App that exposes tools.</li>
            ) : (
              appTools.map((tool) => (
                <li
                  key={`app:${tool.name}`}
                  className={`item ${selectedAppTool?.name === tool.name ? 'active' : ''}`}
                  onClick={() => selectAppTool(tool)}
                >
                  <span className="item-name">
                    {tool.name}
                    <span className="ui-pill app-only">app</span>
                  </span>
                  {tool.description && <span className="item-desc">{tool.description}</span>}
                </li>
              ))
            )
          ) : listedTools.length === 0 ? (
            <li className="item muted">No tools in this view.</li>
          ) : (
            listedTools.map(tool => {
              const hasUi = !!safeUiUri(tool);
              const appOnly = isToolVisibilityAppOnly(tool);
              return (
                <li
                  key={tool.name}
                  className={`item ${selected?.name === tool.name ? 'active' : ''}`}
                  onClick={() => selectTool(tool)}
                >
                  <span className="item-name">
                    {tool.name}
                    {hasUi && <span className="ui-pill">UI</span>}
                    {appOnly && <span className="ui-pill app-only">app</span>}
                  </span>
                  {tool.description && <span className="item-desc">{tool.description}</span>}
                </li>
              );
            })
          )}
        </ul>
      </aside>

      <section className="detail-panel">
        {detailTool ? (
          <>
            <h3>
              {detailTool.name}
              {!detailIsApp && uiResourceUri && <span className="ui-pill">MCP App</span>}
              {detailIsApp && <span className="ui-pill app-only">app tool</span>}
              {!detailIsApp && isToolVisibilityAppOnly(detailTool) && (
                <span className="ui-pill app-only">app-only</span>
              )}
            </h3>
            {detailTool.description && <p className="description">{detailTool.description}</p>}
            {!detailIsApp && uiResourceUri && (
              <p className="uri-display"><strong>UI:</strong> {uiResourceUri}</p>
            )}
            {detailIsApp && viewHostTool && (
              <p className="tool-filter-hint">
                Hosted by open View from <code>{viewHostTool.name}</code>
              </p>
            )}

            {detailTool.inputSchema?.properties && (
              <div className="params-form">
                <h4>Parameters</h4>
                {Object.entries(detailTool.inputSchema.properties).map(([key, schema]) => (
                  <div key={key} className="param-field">
                    <label>
                      <span className="param-name">{key}</span>
                      {detailTool.inputSchema.required?.includes(key) && <span className="required">*</span>}
                      <span className="param-type">{schema.type || 'any'}</span>
                    </label>
                    {schema.description && <small>{schema.description}</small>}
                    <input
                      type="text"
                      value={params[key] || ''}
                      onChange={e => setParams({ ...params, [key]: e.target.value })}
                      placeholder={schema.type === 'object' || schema.type === 'array' ? 'JSON value' : `${schema.type || 'value'}`}
                    />
                  </div>
                ))}
              </div>
            )}

            {detailIsApp ? (
              <button
                className="btn btn-primary execute-btn"
                onClick={executeAppTool}
                disabled={loading || !appBridge}
              >
                {loading ? 'Calling app tool…' : 'Call app tool'}
              </button>
            ) : (
              <div className="execute-btn-row">
                <button
                  className="btn btn-primary execute-btn"
                  onClick={executeTool}
                  disabled={loading || !hostExecutable}
                  title={
                    hostExecutable
                      ? undefined
                      : 'App-only tool: not executable from the host agent surface'
                  }
                >
                  {loading
                    ? (uiResourceUri ? 'Executing…' : 'Executing...')
                    : (uiResourceUri ? 'Execute and Render' : 'Execute')}
                </button>
                {loading && (
                  <button
                    type="button"
                    className="btn btn-sm execute-cancel-btn"
                    onClick={cancelExecution}
                  >
                    Cancel
                  </button>
                )}
              </div>
            )}

            {!detailIsApp && !hostExecutable && (
              <p className="tool-filter-hint">
                App-only tool — host Execute is disabled. An MCP App may still call it via tools/call.
              </p>
            )}

            {result && <ResultView result={result} />}
          </>
        ) : (
          !showApp && (
            <div className="empty">Select a tool to inspect and execute it.</div>
          )
        )}

        {/* Keep View mounted across Tools / All / App tools tabs */}
        {showApp && viewHostTool && viewHostUiUri && sandboxUrl && (
          <McpAppHost
            key={`${viewHostTool.name}:${appSessionKey}`}
            sandboxUrl={sandboxUrl}
            tool={viewHostTool}
            tools={tools}
            resources={resources}
            toolInput={lastArgs}
            resultPromise={resultPromise}
            resourcePromise={resourcePromise}
            mcpRequest={mcpRequest}
            serverCapabilities={serverCapabilities}
            sessionAllowToolsRef={sessionAllowToolsRef}
            callRequestId={callRequestId}
            onAppMessage={onAppMessage}
            onUpdateModelContext={onUpdateModelContext}
            onAppToolsChange={(next) => {
              if (Array.isArray(next)) {
                setAppTools(next);
              } else if (next == null) {
                setAppTools([]);
                setSelectedAppTool(null);
              }
            }}
            onAppBridgeChange={setAppBridge}
            onTeardown={closeView}
          />
        )}

        {showApp && viewHostTool && viewHostUiUri && !sandboxUrl && (
          <div className="result result-error">
            <h4>MCP App unavailable</h4>
            <pre>Sandbox origin is not running. Restart mcp-bench after building the client.</pre>
          </div>
        )}
      </section>
    </div>
  );
});

export default ToolPanel;
