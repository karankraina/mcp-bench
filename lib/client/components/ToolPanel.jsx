import React, { useState } from 'react';
import ResultView from './ResultView.jsx';

export default function ToolPanel({ tools, mcpRequest }) {
  const [selected, setSelected] = useState(null);
  const [params, setParams] = useState({});
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  function selectTool(tool) {
    setSelected(tool);
    setResult(null);
    const initial = {};
    if (tool.inputSchema?.properties) {
      for (const key of Object.keys(tool.inputSchema.properties)) {
        initial[key] = '';
      }
    }
    setParams(initial);
  }

  async function executeTool() {
    if (!selected) return;
    setLoading(true);
    setResult(null);
    try {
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
      const res = await mcpRequest('tools/call', { name: selected.name, arguments: args });
      setResult({ ok: true, data: res });
    } catch (err) {
      setResult({ ok: false, error: err.message });
    } finally {
      setLoading(false);
    }
  }

  if (tools.length === 0) {
    return <div className="empty">No tools available from this MCP server.</div>;
  }

  return (
    <div className="split-panel">
      <aside className="list-panel">
        <h3>Available Tools</h3>
        <ul className="item-list">
          {tools.map(tool => (
            <li
              key={tool.name}
              className={`item ${selected?.name === tool.name ? 'active' : ''}`}
              onClick={() => selectTool(tool)}
            >
              <span className="item-name">{tool.name}</span>
              {tool.description && <span className="item-desc">{tool.description}</span>}
            </li>
          ))}
        </ul>
      </aside>

      <section className="detail-panel">
        {selected ? (
          <>
            <h3>{selected.name}</h3>
            {selected.description && <p className="description">{selected.description}</p>}

            {selected.inputSchema?.properties && (
              <div className="params-form">
                <h4>Parameters</h4>
                {Object.entries(selected.inputSchema.properties).map(([key, schema]) => (
                  <div key={key} className="param-field">
                    <label>
                      <span className="param-name">{key}</span>
                      {selected.inputSchema.required?.includes(key) && <span className="required">*</span>}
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

            <button className="btn btn-primary execute-btn" onClick={executeTool} disabled={loading}>
              {loading ? 'Executing...' : 'Execute'}
            </button>

            {result && <ResultView result={result} />}
          </>
        ) : (
          <div className="empty">Select a tool to inspect and execute it.</div>
        )}
      </section>
    </div>
  );
}
