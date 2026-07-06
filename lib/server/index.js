const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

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

  app.use(express.json());
  app.use(session({
    secret: 'mcp-bench-secret-' + Date.now(),
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false }
  }));

  const distPath = path.join(__dirname, '../../dist');
  if (fs.existsSync(path.join(distPath, 'assets'))) {
    app.use('/assets', express.static(path.join(distPath, 'assets')));
  }

  app.get('/api/info', (req, res) => {
    res.json({ mcpUrl });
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

  async function sendMcpRequest(req, jsonRpcPayload) {
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream'
    };

    if (req.session.mcpSessionId) {
      headers['Mcp-Session-Id'] = req.session.mcpSessionId;
    }

    if (req.session.accessToken) {
      headers['Authorization'] = `Bearer ${req.session.accessToken}`;
    }

    return await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(jsonRpcPayload)
    });
  }

  app.post('/api/mcp', async (req, res) => {
    const { method, params } = req.body;

    if (!req.session.mcpSessionId) {
      req.session.mcpSessionId = null;
    }

    const isNotification = method.startsWith('notifications/');

    const jsonRpcPayload = {
      jsonrpc: '2.0',
      method,
      params: params || {}
    };

    if (!isNotification) {
      jsonRpcPayload.id = Date.now();
    }

    try {
      let response = await sendMcpRequest(req, jsonRpcPayload);

      const sessionId = response.headers.get('mcp-session-id');
      if (sessionId) {
        req.session.mcpSessionId = sessionId;
      }

      // If 401 and we have a refresh token, try refreshing once
      if (response.status === 401 && req.session.refreshToken) {
        const refreshed = await refreshAccessToken(req.session);
        if (refreshed) {
          response = await sendMcpRequest(req, jsonRpcPayload);
          const newSessionId = response.headers.get('mcp-session-id');
          if (newSessionId) {
            req.session.mcpSessionId = newSessionId;
          }
        }
      }

      if (response.status === 401) {
        const wwwAuth = response.headers.get('www-authenticate') || '';
        return res.status(401).json({
          error: 'unauthorized',
          wwwAuthenticate: wwwAuth,
          message: 'MCP server requires authentication'
        });
      }

      if (isNotification || response.status === 202 || response.status === 204) {
        return res.json({ result: null });
      }

      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('text/event-stream')) {
        const text = await response.text();
        const lines = text.split('\n');
        const results = [];
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              results.push(JSON.parse(line.slice(6)));
            } catch {}
          }
        }
        const match = results.find(r => r.id === jsonRpcPayload.id) || results[results.length - 1];
        res.json(match || { result: null });
      } else {
        const data = await response.json();
        res.json(data);
      }
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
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

  app.delete('/api/session', (req, res) => {
    req.session.destroy();
    res.json({ ok: true });
  });

  app.get('*', (req, res) => {
    res.send(getClientHtml());
  });

  const server = app.listen(port === 0 ? 0 : port, () => {
    const actualPort = server.address().port;
    const url = `http://localhost:${actualPort}`;
    console.log(`\n  MCP Bench running at ${url}`);
    console.log(`  Connected to MCP server: ${mcpUrl}\n`);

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
