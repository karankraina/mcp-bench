const { EventEmitter } = require('events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  PromptListChangedNotificationSchema
} = require('@modelcontextprotocol/sdk/types.js');

/**
 * Per Express-session MCP SDK Client + Streamable HTTP transport.
 * Emits list_changed notifications for SSE fan-out to the browser host.
 */
class McpSessionManager {
  constructor(mcpUrl) {
    this.mcpUrl = mcpUrl;
    /** @type {Map<string, { client: import('@modelcontextprotocol/sdk/client/index.js').Client, transport: import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransport, emitter: EventEmitter, getAccessToken: () => string|undefined }>} */
    this.sessions = new Map();
  }

  has(sessionId) {
    return this.sessions.has(sessionId);
  }

  getClient(sessionId) {
    return this.sessions.get(sessionId)?.client || null;
  }

  getEmitter(sessionId) {
    return this.sessions.get(sessionId)?.emitter || null;
  }

  async close(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    this.sessions.delete(sessionId);
    try {
      await entry.transport.terminateSession();
    } catch {
      // Server may not support DELETE (405) — ignore
    }
    try {
      await entry.client.close();
    } catch {
      // ignore
    }
    entry.emitter.removeAllListeners();
  }

  /**
   * Create (or replace) an SDK Client for this Express session.
   * @param {string} sessionId express-session id
   * @param {object} options
   */
  async connect(sessionId, options = {}) {
    await this.close(sessionId);

    const {
      clientInfo = { name: 'mcp-bench', version: '0.0.2' },
      capabilities = {},
      getAccessToken = () => undefined,
      refreshAccessToken = null
    } = options;

    const emitter = new EventEmitter();
    emitter.setMaxListeners(50);

    let refreshing = null;
    const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers || {});
        const token = getAccessToken();
        if (token) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        let response = await fetch(url, { ...init, headers });

        if (response.status === 401 && typeof refreshAccessToken === 'function') {
          if (!refreshing) {
            refreshing = refreshAccessToken().finally(() => {
              refreshing = null;
            });
          }
          const refreshed = await refreshing;
          if (refreshed) {
            const retryHeaders = new Headers(init?.headers || {});
            const next = getAccessToken();
            if (next) retryHeaders.set('Authorization', `Bearer ${next}`);
            response = await fetch(url, { ...init, headers: retryHeaders });
          }
        }
        return response;
      }
    });

    const client = new Client(clientInfo, { capabilities });

    await client.connect(transport);

    const forward = (method) => {
      emitter.emit('notification', { method, params: {} });
    };

    try {
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        forward('notifications/tools/list_changed');
      });
    } catch {
      // Server may not advertise tools.listChanged
    }
    try {
      client.setNotificationHandler(ResourceListChangedNotificationSchema, () => {
        forward('notifications/resources/list_changed');
      });
    } catch {
      // optional
    }
    try {
      client.setNotificationHandler(PromptListChangedNotificationSchema, () => {
        forward('notifications/prompts/list_changed');
      });
    } catch {
      // optional
    }

    this.sessions.set(sessionId, { client, transport, emitter, getAccessToken });

    return {
      protocolVersion: transport.protocolVersion,
      capabilities: client.getServerCapabilities() || {},
      serverInfo: client.getServerVersion() || clientInfo
    };
  }

  /**
   * Dispatch an MCP method through the session Client.
   */
  async request(sessionId, method, params = {}, { signal } = {}) {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      const err = new Error('MCP client not connected; call initialize first');
      err.code = -32000;
      throw err;
    }

    const { client } = entry;
    const options = signal ? { signal } : undefined;

    switch (method) {
      case 'tools/list':
        return client.listTools(params || {}, options);
      case 'tools/call':
        return client.callTool(params || {}, undefined, options);
      case 'prompts/list':
        return client.listPrompts(params || {}, options);
      case 'prompts/get':
        return client.getPrompt(params || {}, options);
      case 'resources/list':
        return client.listResources(params || {}, options);
      case 'resources/read':
        return client.readResource(params || {}, options);
      case 'resources/templates/list':
        return client.listResourceTemplates(params || {}, options);
      case 'ping':
        return client.ping(options);
      default: {
        const err = new Error(`Unsupported MCP method via SDK client: ${method}`);
        err.code = -32601;
        throw err;
      }
    }
  }
}

module.exports = { McpSessionManager };
