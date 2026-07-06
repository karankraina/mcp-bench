import React from 'react';

export default function ResultView({ result }) {
  if (!result) return null;

  if (!result.ok) {
    return (
      <div className="result result-error">
        <h4>Error</h4>
        <pre>{result.error}</pre>
      </div>
    );
  }

  const data = result.data;

  if (data?.content) {
    return (
      <div className="result result-success">
        <h4>Result</h4>
        {data.content.map((item, i) => (
          <div key={i} className="content-item">
            {item.type === 'text' && <pre className="text-content">{item.text}</pre>}
            {item.type === 'image' && (
              <img src={`data:${item.mimeType};base64,${item.data}`} alt="result" className="image-content" />
            )}
            {item.type === 'resource' && (
              <div className="resource-content">
                <strong>{item.resource?.uri}</strong>
                <pre>{item.resource?.text || JSON.stringify(item.resource, null, 2)}</pre>
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (data?.messages) {
    return (
      <div className="result result-success">
        <h4>Prompt Messages</h4>
        {data.messages.map((msg, i) => (
          <div key={i} className="message-item">
            <span className="message-role">{msg.role}</span>
            <div className="message-content">
              {msg.content?.type === 'text' && <pre>{msg.content.text}</pre>}
              {typeof msg.content === 'string' && <pre>{msg.content}</pre>}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (data?.contents) {
    return (
      <div className="result result-success">
        <h4>Resource Contents</h4>
        {data.contents.map((item, i) => (
          <div key={i} className="content-item">
            <strong>{item.uri}</strong>
            <pre className="text-content">{item.text || JSON.stringify(item, null, 2)}</pre>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="result result-success">
      <h4>Result</h4>
      <pre>{JSON.stringify(data, null, 2)}</pre>
    </div>
  );
}
