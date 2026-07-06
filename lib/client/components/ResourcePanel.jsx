import React, { useState } from 'react';
import ResultView from './ResultView.jsx';

export default function ResourcePanel({ resources, mcpRequest }) {
  const [selected, setSelected] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  async function readResource(resource) {
    setSelected(resource);
    setLoading(true);
    setResult(null);
    try {
      const res = await mcpRequest('resources/read', { uri: resource.uri });
      setResult({ ok: true, data: res });
    } catch (err) {
      setResult({ ok: false, error: err.message });
    } finally {
      setLoading(false);
    }
  }

  if (resources.length === 0) {
    return <div className="empty">No resources available from this MCP server.</div>;
  }

  return (
    <div className="split-panel">
      <aside className="list-panel">
        <h3>Available Resources</h3>
        <ul className="item-list">
          {resources.map(resource => (
            <li
              key={resource.uri}
              className={`item ${selected?.uri === resource.uri ? 'active' : ''}`}
              onClick={() => readResource(resource)}
            >
              <span className="item-name">{resource.name || resource.uri}</span>
              {resource.description && <span className="item-desc">{resource.description}</span>}
              <span className="item-uri">{resource.uri}</span>
            </li>
          ))}
        </ul>
      </aside>

      <section className="detail-panel">
        {selected ? (
          <>
            <h3>{selected.name || selected.uri}</h3>
            {selected.description && <p className="description">{selected.description}</p>}
            <p className="uri-display"><strong>URI:</strong> {selected.uri}</p>
            {selected.mimeType && <p><strong>MIME:</strong> {selected.mimeType}</p>}

            <button className="btn btn-primary execute-btn" onClick={() => readResource(selected)} disabled={loading}>
              {loading ? 'Reading...' : 'Read Resource'}
            </button>

            {result && <ResultView result={result} />}
          </>
        ) : (
          <div className="empty">Select a resource to read its contents.</div>
        )}
      </section>
    </div>
  );
}
