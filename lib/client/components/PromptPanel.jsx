import React, { useState } from 'react';
import ResultView from './ResultView.jsx';

export default function PromptPanel({ prompts, mcpRequest }) {
  const [selected, setSelected] = useState(null);
  const [args, setArgs] = useState({});
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  function selectPrompt(prompt) {
    setSelected(prompt);
    setResult(null);
    const initial = {};
    if (prompt.arguments) {
      for (const arg of prompt.arguments) {
        initial[arg.name] = '';
      }
    }
    setArgs(initial);
  }

  async function executePrompt() {
    if (!selected) return;
    setLoading(true);
    setResult(null);
    try {
      const promptArgs = {};
      for (const [key, val] of Object.entries(args)) {
        if (val !== '') promptArgs[key] = val;
      }
      const res = await mcpRequest('prompts/get', { name: selected.name, arguments: promptArgs });
      setResult({ ok: true, data: res });
    } catch (err) {
      setResult({ ok: false, error: err.message });
    } finally {
      setLoading(false);
    }
  }

  if (prompts.length === 0) {
    return <div className="empty">No prompts available from this MCP server.</div>;
  }

  return (
    <div className="split-panel">
      <aside className="list-panel">
        <h3>Available Prompts</h3>
        <ul className="item-list">
          {prompts.map(prompt => (
            <li
              key={prompt.name}
              className={`item ${selected?.name === prompt.name ? 'active' : ''}`}
              onClick={() => selectPrompt(prompt)}
            >
              <span className="item-name">{prompt.name}</span>
              {prompt.description && <span className="item-desc">{prompt.description}</span>}
            </li>
          ))}
        </ul>
      </aside>

      <section className="detail-panel">
        {selected ? (
          <>
            <h3>{selected.name}</h3>
            {selected.description && <p className="description">{selected.description}</p>}

            {selected.arguments && selected.arguments.length > 0 && (
              <div className="params-form">
                <h4>Arguments</h4>
                {selected.arguments.map(arg => (
                  <div key={arg.name} className="param-field">
                    <label>
                      <span className="param-name">{arg.name}</span>
                      {arg.required && <span className="required">*</span>}
                    </label>
                    {arg.description && <small>{arg.description}</small>}
                    <input
                      type="text"
                      value={args[arg.name] || ''}
                      onChange={e => setArgs({ ...args, [arg.name]: e.target.value })}
                      placeholder={arg.name}
                    />
                  </div>
                ))}
              </div>
            )}

            <button className="btn btn-primary execute-btn" onClick={executePrompt} disabled={loading}>
              {loading ? 'Loading...' : 'Get Prompt'}
            </button>

            {result && <ResultView result={result} />}
          </>
        ) : (
          <div className="empty">Select a prompt to inspect and execute it.</div>
        )}
      </section>
    </div>
  );
}
