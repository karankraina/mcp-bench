import React from 'react';

/**
 * Debug panel for ui/message and ui/update-model-context payloads.
 * Values are stored for inspection only — not injected into tools/call.
 */
export default function ModelContextPanel({ messages = [], modelContext, onClear }) {
  const hasMessages = messages.length > 0;
  const hasContext = modelContext != null;

  if (!hasMessages && !hasContext) {
    return (
      <div className="empty">
        No app messages or model context yet. MCP Apps can send <code>ui/message</code> and{' '}
        <code>ui/update-model-context</code>; they appear here for debugging only (no embedded
        agent turn).
      </div>
    );
  }

  return (
    <div className="model-context-panel">
      <div className="model-context-header">
        <h3>App → host context</h3>
        <button type="button" className="btn btn-sm" onClick={onClear}>
          Clear
        </button>
      </div>
      <p className="tool-filter-hint">
        Latest <code>updateModelContext</code> and <code>ui/message</code> payloads are stored
        here for inspection only — not injected into <code>tools/call</code> arguments (mcp-bench
        has no embedded LLM).
      </p>

      {hasContext && (
        <section className="model-context-section">
          <h4>Model context (debug store)</h4>
          <pre className="model-context-pre">{JSON.stringify(modelContext, null, 2)}</pre>
        </section>
      )}

      {hasMessages && (
        <section className="model-context-section">
          <h4>Messages ({messages.length})</h4>
          <ul className="model-context-messages">
            {[...messages].reverse().map((entry, i) => (
              <li key={`${entry.at}-${i}`}>
                <span className="model-context-time">
                  {new Date(entry.at).toLocaleTimeString()}
                </span>
                <pre className="model-context-pre">{JSON.stringify(entry.payload, null, 2)}</pre>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
