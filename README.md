# mcp-bench

An interactive tool for exploring and testing MCP (Model Context Protocol) servers over HTTP.

Connect to an MCP server, browse its tools, prompts, and resources, execute them, and render MCP Apps UI resources in a local sandboxed host.

## Features

- Browse and execute **tools**, **prompts**, and **resources** exposed by an MCP server (paginated lists)
- Host **MCP Apps** (`ui://` HTML resources) in a double-iframe sandbox with AppBridge
- Per-session **MCP SDK Client** + Streamable HTTP on the Express proxy (stable JSON-RPC ids, abort on client disconnect)
- Forwards `tools|resources|prompts/list_changed` to open Views over SSE when the server advertised `listChanged`
- **Consent** panel for View `tools/call` and `ui/open-link` (Allow / Deny; optional session allow for tools)
- **Context** tab for `ui/message` and `ui/update-model-context` (next-turn debug store)
- Draft MVP: lists/calls **app-provided tools** when a View advertises `appCapabilities.tools`
- OAuth support with **Dynamic Client Registration (DCR)** and PKCE (basic; see Limitations)
- Automatic **token refresh** when access tokens expire
- Falls back to manual Bearer token input when OAuth isn't available
- Dark-themed, minimal UI with no external styling dependencies

## Installation

```bash
npm install -g mcp-bench
```

Or run directly without installing:

```bash
npx mcp-bench --url=http://your-mcp-server.example.com/mcp
```

## Usage

```bash
mcp-bench --url=<MCP server URL>
```

This starts a local web server on a random available port, opens your browser, and presents a UI to interact with the MCP server.

### Options

| Flag | Description |
|------|-------------|
| `--url=<url>` | **(required)** The HTTP URL of the MCP server to connect to |

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Pin the local web server to a specific port | auto (random available) |
| `SANDBOX_PORT` | Port for the MCP Apps sandbox origin (must differ from `PORT`) | `PORT + 1` |

### Examples

```bash
# Connect to a local MCP server
mcp-bench --url=http://localhost:8080/mcp

# Connect to a remote MCP server on a custom port
PORT=4000 mcp-bench --url=https://mcp.example.com/api

# Run via npx without global install
npx mcp-bench --url=http://localhost:8080/mcp
```

## Authentication

### OAuth (automatic)

When the MCP server returns `401 Unauthorized`, mcp-bench will:

1. Check `/.well-known/oauth-protected-resource` on the MCP server origin
2. Discover the authorization server via `/.well-known/oauth-authorization-server`
3. If the server supports Dynamic Client Registration, register automatically and redirect you to login
4. After authorization, the token is stored in-session and refreshed automatically on expiry

### Manual Token

If the MCP server doesn't support OAuth discovery or DCR, you'll be prompted to paste a Bearer token manually.

## Product scope

mcp-bench is a **local CLI** MCP Apps conformance / debug host (localhost sandbox), not a production multi-tenant Apps runtime.

## MCP Apps host notes

- Tools without `"model"` in `_meta.ui.visibility` are hidden from the default **Tools** list and cannot be Executed from the host. Use **All tools** as a debug inspector only; app-only tools must be called from a View.
- View `tools/call` and View→server `tools/list` are proxied when the MCP server advertises `tools`. List results are filtered to app-callable tools; unknown / non-`app` names are rejected on call. `extra.signal` is forwarded to `/api/mcp`.
- `hostCapabilities.serverTools` / `serverResources` / `serverPrompts` are advertised only when the server has those capabilities; `listChanged` only when the server advertised it (SSE forwards accordingly). View handlers for resources/prompts are registered only when advertised.
- Completed host tool calls (including failures) are sent as `ui/notifications/tool-result` with `isError` when needed; **Cancel** aborts the host `tools/call` and maps to `tool-cancelled`.
- UI MIME accepts `text/html` with `profile=mcp-app` (any param order; `charset` ignored). HTML must include `<!DOCTYPE html>` and `<html>`. Decoded HTML is capped (~1.5M chars). When a tool’s UI URI is set, `resources/read` content must match that URI exactly.
- Content-level `_meta.ui.csp` / `permissions` **replace** listing values when present (no nested key merge).
- Sandbox CSP: session-minted one-shot `cspToken` via `POST /api/sandbox-csp` (no query `?csp=`). Token is bound to the session cookie **and** mint-time `hostOrigin`; stored CSP is sanitized (same domain lists as the CSP header). Sandbox posts `sandbox-resource-error` (and the host times out `ui/initialize`) if message CSP ≠ applied header CSP. Sandbox URL also carries `hostOrigin`; referrer must match.
- Flexible inline sizing: host applies View `ui/notifications/size-changed` width/height (`maxWidth: 100%`).
- App-owned tools: host refreshes on View `notifications/tools/list_changed`.
- `hostContext.toolInfo.id` is a host-synthesized UUID (proxy does not expose the SDK JSON-RPC id of `tools/call`).
- `ui/notifications/tool-input-partial` is not sent (unsupported). `sampling` is not advertised.
- Empty `ui/update-model-context` clears the Context store. Messages and model-context updates require text-only content blocks (plus optional `structuredContent` on context).
- Model context / messages are stored in the **Context** tab only — not injected into an agent turn or `tools/call` arguments (no embedded LLM).
- Permissions (`allow`) are set on both the outer sandbox iframe and the inner View so Permissions Policy can delegate (e.g. `clipboard-write`). Downloads and View `resources/read` use the consent modal; http(s) download fetch uses `credentials: 'omit'`, no redirects, and blocks loopback/private/link-local/CGNAT/IPv4-mapped hosts. Reconnect flush-unmounts any open View and awaits teardown before destroying the session. Host Cancel aborts both `tools/call` and the UI `resources/read` prefetch.
- `_meta.ui.domain` is **ignored** (default sandbox origin only); a console warning is logged. CORS/OAuth allowlists for that hostname will not match localhost.
- Session cookie uses `secure: false` (HTTP localhost). OAuth does not yet send RFC 8707 `resource` on authorize/token. Streamable HTTP only (no SSE transport fallback).
- Reconnect closes the SDK client and attempts MCP session `DELETE` (`terminateSession`) before destroying the Express session.

## Development

```bash
# Install dependencies
npm install

# Run the Vite dev server (with HMR) for the frontend
npm run dev:client

# In another terminal, start the backend pointed at your MCP server
node bin/cli.js --url=http://localhost:8080/mcp

# Build the frontend for production
npm run build:client

# Host helper / CSP unit tests
npm test
```

The Vite dev server proxies `/api` requests to `http://localhost:3456`, so both can run simultaneously during development.

## How It Works

```
┌─────────────┐       ┌──────────────┐       ┌────────────────┐
│   Browser   │──────▶│  mcp-bench   │──────▶│   MCP Server   │
│  (React UI) │◀──────│  (Express +  │◀──────│  (target URL)  │
└─────────────┘       │  SDK Client) │       └────────────────┘
      │               └──────────────┘
      │  sandbox iframe       ▲
      └──────────▶ localhost:SANDBOX_PORT
                  SSE /api/events (list_changed)
```

- The **Express server** holds a per-browser-session MCP **SDK Client** (Streamable HTTP)
- It manages OAuth tokens and MCP session lifecycle (including DELETE on reconnect)
- A separate **sandbox origin** serves the outer iframe proxy for MCP Apps
- The **React frontend** is built with Vite and served as static assets by Express
- AppBridge uses `client: null` with manual View→server handlers; server notifications are forwarded over SSE into the bridge

## License

ISC
