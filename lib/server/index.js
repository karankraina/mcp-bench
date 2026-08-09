const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { buildCspHeader, normalizeCsp } = require('./csp.js');
const { putCsp, takeCsp, parseHostOrigin } = require('./cspStore.js');
const { McpSessionManager } = require('./mcpSessionManager.js');

function getClientHtml() {
  const distPath = path.join(__dirname, '../../dist');
  const indexPath = path.join(distPath, 'index.html');

  if (fs.existsSync(indexPath)) {
    return fs.readFileSync(indexPath, 'utf-8');
  }

  const assetsDir = path.join(distPath, 'assets');
  let jsFile = '';
  let cssFile = '';

  if (fs.existsSync(assetsDir)) {
    const files = fs.readdirSync(assetsDir);
    jsFile = files.find(f => f.endsWith('.js')) || '';
    cssFile = files.find(f => f.endsWith('.css')) || '';
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>MCP Bench</title>
  ${cssFile ? `<link rel="stylesheet" href="/assets/${cssFile}"/>` : ''}
</head>
<body>
  <div id="root"></div>
  ${jsFile ? `<script type="module" src="/assets/${jsFile}"></script>` : '<p>Client not built. Run npm run build:client first.</p>'}
</body>
</html>`;
}

function generateCodeVerifier() {
  return crypto.randomBytes(32).toString('base64url');
}

function generateCodeChallenge(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

function getBaseUrl(urlStr) {
  const u = new URL(urlStr);
  return `${u.protocol}//${u.host}`;
}

function startSandboxServer(distPath, sandboxPort, sessionConfig) {
  const sandboxApp = express();
  // Same store/secret/name as host; do not mint a new cookie if sid missing
  // (avoids overwriting the host session cookie on localhost).
  sandboxApp.use(session({
    ...sessionConfig,
    saveUninitialized: false
  }));

  sandboxApp.get(['/', '/sandbox.html'], (req, res) => {
    const hostOrigin = parseHostOrigin(req.query.hostOrigin);
    if (!hostOrigin) {
      return res.status(400).send('Missing or invalid hostOrigin query param');
    }

    if (typeof req.query.cspToken !== 'string') {
      return res.status(400).send('Missing cspToken (query ?csp= is not supported)');
    }
    const cspConfig = takeCsp(req.query.cspToken, req.sessionID, hostOrigin);
    if (!cspConfig) {
      return res.status(400).send(
        'Unknown, expired, already-used, or session/hostOrigin-mismatched cspToken'
      );
    }

    const applied = cspConfig && typeof cspConfig === 'object' ? cspConfig : {};
    const cspHeader = buildCspHeader(applied);
    console.info('[Sandbox] CSP:', cspHeader);
    res.setHeader('Content-Security-Policy', cspHeader);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

    const sandboxHtml = path.join(distPath, 'sandbox.html');
    if (!fs.existsSync(sandboxHtml)) {
      return res.status(404).send('sandbox.html not built. Run npm run build:client first.');
    }
    let html = fs.readFileSync(sandboxHtml, 'utf-8');
    const inject =
      `<script>window.__MCP_BENCH_HOST_ORIGIN__=${JSON.stringify(hostOrigin)};`
      + `window.__MCP_BENCH_APPLIED_CSP__=${JSON.stringify(applied)};</script>`;
    html = html.includes('</head>')
      ? html.replace('</head>', `${inject}</head>`)
      : inject + html;
    res.type('html').send(html);
  });

  const assetsDir = path.join(distPath, 'assets');
  if (fs.existsSync(assetsDir)) {
    sandboxApp.use('/assets', express.static(assetsDir));
  }

  sandboxApp.use((_req, res) => {
    res.status(404).send('Only sandbox.html is served on this port');
  });

  return new Promise((resolve, reject) => {
    const server = sandboxApp.listen(sandboxPort, (err) => {
      if (err) return reject(err);
      resolve(server);
    });
  });
}

async function discoverOAuth(mcpUrl) {
  const baseUrl = getBaseUrl(mcpUrl);

  // Step 1: Check /.well-known/oauth-protected-resource
  let resourceMeta = null;
  try {
    const res = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
    if (res.ok) {
      resourceMeta = await res.json();
    }
  } catch {}

  // Step 2: Determine authorization server URL
  let authServerUrl = baseUrl;
  if (resourceMeta?.authorization_servers?.length) {
    authServerUrl = resourceMeta.authorization_servers[0];
  }

  // Step 3: Fetch authorization server metadata
  let authMeta = null;
  try {
    const res = await fetch(`${authServerUrl}/.well-known/oauth-authorization-server`);
    if (res.ok) {
      authMeta = await res.json();
    }
  } catch {}

  if (!authMeta) return null;

  return {
    resourceMeta,
    authMeta,
    authServerUrl,
    supportsDCR: !!authMeta.registration_endpoint
  };
}

async function registerClient(registrationEndpoint, redirectUri) {
  const res = await fetch(registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'MCP Bench',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    })
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`DCR failed (${res.status}): ${text}`);
  }

  return await res.json();
}

function startServer({ mcpUrl, port }) {
  const app = express();
  let sandboxUrl = null;
  const mcpSessions = new McpSessionManager(mcpUrl);
  const sessionSecret = crypto.randomBytes(32).toString('hex');
  const sessionStore = new session.MemoryStore();
  const sessionConfig = {
    name: 'mcp_bench.sid',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: true,
    store: sessionStore,
    cookie: { secure: false } // local CLI; not a production HTTPS host
  };
  const sessionMiddleware = session(sessionConfig);

  app.use(express.json());
  app.use(sessionMiddleware);

  const distPath = path.join(__dirname, '../../dist');
  if (fs.existsSync(path.join(distPath, 'assets'))) {
    app.use('/assets', express.static(path.join(distPath, 'assets')));
  }

  app.get('/api/info', (req, res) => {
    res.json({ mcpUrl, sandboxUrl });
  });

  // Register CSP for sandbox load via short-lived one-shot token (session + hostOrigin bound)
  app.post('/api/sandbox-csp', (req, res) => {
    if (!req.sessionID) {
      return res.status(401).json({ error: 'Session required' });
    }
    try {
      const hostOrigin = parseHostOrigin(req.get('Origin'))
        || parseHostOrigin(req.body?.hostOrigin);
      if (!hostOrigin) {
        return res.status(400).json({ error: 'hostOrigin required (Origin header or body)' });
      }
      const applied = normalizeCsp(req.body?.csp);
      const token = putCsp(applied, req.sessionID, hostOrigin);
      res.json({ token, csp: applied });
    } catch (err) {
      res.status(400).json({ error: err.message || String(err) });
    }
  });

  // Discover OAuth support on the MCP server
  app.get('/api/auth/discover', async (req, res) => {
    try {
      const oauth = await discoverOAuth(mcpUrl);
      if (!oauth) {
        return res.json({ supported: false });
      }
      req.session.oauthMeta = oauth;
      return res.json({
        supported: true,
        supportsDCR: oauth.supportsDCR,
        authorizationEndpoint: oauth.authMeta.authorization_endpoint,
        tokenEndpoint: oauth.authMeta.token_endpoint
      });
    } catch (err) {
      res.json({ supported: false, error: err.message });
    }
  });

  // Start the OAuth flow: DCR + return authorization URL
  app.get('/api/auth/start', async (req, res) => {
    try {
      const oauth = req.session.oauthMeta || await discoverOAuth(mcpUrl);
      if (!oauth || !oauth.supportsDCR) {
        return res.status(400).json({ error: 'OAuth DCR not supported' });
      }

      const host = req.headers.host || `localhost:${req.socket.localPort}`;
      const redirectUri = `http://${host}/oauth/callback`;

      // Dynamic Client Registration
      const clientInfo = await registerClient(oauth.authMeta.registration_endpoint, redirectUri);
      req.session.oauthClient = clientInfo;
      req.session.oauthMeta = oauth;

      // PKCE
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = generateCodeChallenge(codeVerifier);
      const state = crypto.randomBytes(16).toString('hex');

      req.session.oauthCodeVerifier = codeVerifier;
      req.session.oauthState = state;

      const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientInfo.client_id,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256'
      });

      if (oauth.authMeta.scopes_supported?.length) {
        params.set('scope', oauth.authMeta.scopes_supported.join(' '));
      }

      const authUrl = `${oauth.authMeta.authorization_endpoint}?${params.toString()}`;
      res.json({ authUrl });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // OAuth callback - exchange code for token
  app.get('/oauth/callback', async (req, res) => {
    const { code, state } = req.query;

    if (!code || state !== req.session.oauthState) {
      return res.status(400).send('Invalid OAuth callback: state mismatch or missing code.');
    }

    try {
      const oauth = req.session.oauthMeta;
      const clientInfo = req.session.oauthClient;
      const codeVerifier = req.session.oauthCodeVerifier;
      const host = req.headers.host || `localhost:${req.socket.localPort}`;
      const redirectUri = `http://${host}/oauth/callback`;

      const tokenRes = await fetch(oauth.authMeta.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientInfo.client_id,
          code_verifier: codeVerifier
        }).toString()
      });

      if (!tokenRes.ok) {
        const text = await tokenRes.text();
        return res.status(500).send(`Token exchange failed: ${text}`);
      }

      const tokenData = await tokenRes.json();
      req.session.accessToken = tokenData.access_token;
      if (tokenData.refresh_token) {
        req.session.refreshToken = tokenData.refresh_token;
      }

      // Redirect back to the app
      res.redirect('/');
    } catch (err) {
      res.status(500).send(`OAuth error: ${err.message}`);
    }
  });

  async function refreshAccessToken(session) {
    if (!session.refreshToken || !session.oauthMeta || !session.oauthClient) {
      return false;
    }

    try {
      const tokenRes = await fetch(session.oauthMeta.authMeta.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: session.refreshToken,
          client_id: session.oauthClient.client_id
        }).toString()
      });

      if (!tokenRes.ok) return false;

      const tokenData = await tokenRes.json();
      session.accessToken = tokenData.access_token;
      if (tokenData.refresh_token) {
        session.refreshToken = tokenData.refresh_token;
      }
      return true;
    } catch {
      return false;
    }
  }

  function isUnauthorizedError(err) {
    if (!err) return false;
    const name = err.name || '';
    const msg = String(err.message || err);
    return name === 'UnauthorizedError' || /unauthorized/i.test(msg) || err.code === 401;
  }

  app.post('/api/mcp', async (req, res) => {
    const { method, params } = req.body;
    const sid = req.sessionID;

    if (!method || typeof method !== 'string') {
      return res.status(400).json({ error: { message: 'method required', code: -32600 } });
    }

    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    req.on('close', onClose);

    try {
      if (method === 'initialize') {
        const initParams = params || {};
        const result = await mcpSessions.connect(sid, {
          clientInfo: initParams.clientInfo || { name: 'mcp-bench', version: '0.0.2' },
          capabilities: initParams.capabilities || {},
          getAccessToken: () => req.session.accessToken,
          refreshAccessToken: async () => refreshAccessToken(req.session)
        });
        return res.json({ jsonrpc: '2.0', result });
      }

      if (method === 'notifications/initialized') {
        // SDK Client.connect already sent initialized
        return res.json({ jsonrpc: '2.0', result: null });
      }

      if (method.startsWith('notifications/')) {
        return res.json({ jsonrpc: '2.0', result: null });
      }

      if (!mcpSessions.has(sid)) {
        return res.status(400).json({
          error: { message: 'MCP client not connected; call initialize first', code: -32000 }
        });
      }

      const result = await mcpSessions.request(sid, method, params || {}, {
        signal: ac.signal
      });
      return res.json({ jsonrpc: '2.0', result });
    } catch (err) {
      if (isUnauthorizedError(err)) {
        return res.status(401).json({
          error: 'unauthorized',
          message: 'MCP server requires authentication'
        });
      }
      if (err?.name === 'AbortError' || ac.signal.aborted) {
        return res.status(499).json({ error: { message: 'Client closed request', code: -32000 } });
      }
      const message = err?.message || String(err);
      const code = typeof err?.code === 'number' ? err.code : -32000;
      return res.status(500).json({ error: { message, code } });
    } finally {
      req.removeListener('close', onClose);
    }
  });

  // SSE fan-out for MCP list_changed notifications → browser → AppBridge
  app.get('/api/events', (req, res) => {
    const sid = req.sessionID;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(': connected\n\n');

    let emitter = mcpSessions.getEmitter(sid);
    let onNotification = null;

    const attach = (em) => {
      onNotification = (payload) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      em.on('notification', onNotification);
    };

    if (emitter) {
      attach(emitter);
    } else {
      // initialize may still be in flight; retry briefly
      const started = Date.now();
      const wait = setInterval(() => {
        emitter = mcpSessions.getEmitter(sid);
        if (emitter) {
          clearInterval(wait);
          attach(emitter);
          return;
        }
        if (Date.now() - started > 10000) {
          clearInterval(wait);
          res.write(`data: ${JSON.stringify({ method: 'mcp-bench/no-session' })}\n\n`);
        }
      }, 100);
      req.on('close', () => clearInterval(wait));
    }

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      if (emitter && onNotification) {
        emitter.off('notification', onNotification);
      }
    });
  });

  app.post('/api/auth/token', async (req, res) => {
    const { accessToken } = req.body;
    if (accessToken) {
      req.session.accessToken = accessToken;
      res.json({ ok: true });
    } else {
      res.status(400).json({ error: 'No access token provided' });
    }
  });

  app.delete('/api/session', async (req, res) => {
    const sid = req.sessionID;
    await mcpSessions.close(sid);
    req.session.destroy(() => {
      res.json({ ok: true });
    });
  });

  app.get('*', (req, res) => {
    res.send(getClientHtml());
  });

  const server = app.listen(port === 0 ? 0 : port, async () => {
    const actualPort = server.address().port;
    const url = `http://localhost:${actualPort}`;

    const sandboxPort = process.env.SANDBOX_PORT
      ? parseInt(process.env.SANDBOX_PORT, 10)
      : actualPort + 1;

    try {
      await startSandboxServer(distPath, sandboxPort, sessionConfig);
      sandboxUrl = `http://localhost:${sandboxPort}/sandbox.html`;
      console.log(`\n  MCP Bench running at ${url}`);
      console.log(`  Sandbox origin: ${sandboxUrl}`);
      console.log(`  Connected to MCP server: ${mcpUrl}\n`);
    } catch (err) {
      console.error(`\n  Failed to start sandbox server on port ${sandboxPort}: ${err.message}`);
      console.log(`\n  MCP Bench running at ${url}`);
      console.log(`  Connected to MCP server: ${mcpUrl}`);
      console.log(`  MCP Apps rendering disabled (sandbox unavailable)\n`);
    }

    openBrowser(url);
  });
}

function openBrowser(url) {
  const { exec } = require('child_process');
  const platform = process.platform;

  let cmd;
  if (platform === 'darwin') {
    cmd = `open "${url}"`;
  } else if (platform === 'win32') {
    cmd = `start "" "${url}"`;
  } else {
    cmd = `xdg-open "${url}"`;
  }

  exec(cmd, () => {});
}

module.exports = { startServer };
