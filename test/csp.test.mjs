import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  buildCspHeader,
  sanitizeCspDomains,
  normalizeCsp,
  canonicalizeCsp
} = require('../lib/server/csp.js');

describe('buildCspHeader', () => {
  it('uses restrictive defaults when csp omitted', () => {
    const header = buildCspHeader(undefined);
    assert.match(header, /default-src 'none'/);
    assert.match(header, /connect-src 'none'/);
    assert.match(header, /script-src 'self' 'unsafe-inline'/);
    assert.match(header, /worker-src 'self' blob:/);
    assert.match(header, /media-src 'self' data: blob:/);
    assert.doesNotMatch(header, /unsafe-eval/);
    assert.doesNotMatch(header, /connect-src 'self'/);
  });

  it('includes self in connect-src when domains declared', () => {
    const header = buildCspHeader({
      connectDomains: ['https://api.example.com', "https://evil.com; script-src 'unsafe-eval'"],
      resourceDomains: ['https://cdn.example.com', 'https://*.cdn.example.com']
    });
    assert.match(header, /connect-src 'self' https:\/\/api\.example\.com/);
    assert.match(header, /worker-src 'self' blob:/);
    assert.match(header, /https:\/\/cdn\.example\.com/);
    assert.match(header, /https:\/\/\*\.cdn\.example\.com/);
    assert.doesNotMatch(header, /unsafe-eval/);
    assert.equal(
      sanitizeCspDomains(["https://ok.com", "bad;drop", "not-a-url"]).length,
      1
    );
  });

  it('accepts ws/wss connect domains', () => {
    const header = buildCspHeader({
      connectDomains: ['wss://realtime.example.com', 'ws://localhost:9000']
    });
    assert.match(header, /wss:\/\/realtime\.example\.com/);
    assert.match(header, /ws:\/\/localhost:9000/);
    assert.equal(
      sanitizeCspDomains(['wss://ok.example', 'ftp://bad', 'wss://evil;drop']).length,
      1
    );
  });

  it('canonicalizeCsp sorts domain lists for equality', () => {
    assert.equal(
      canonicalizeCsp({ connectDomains: ['https://b.com', 'https://a.com'] }),
      canonicalizeCsp({ connectDomains: ['https://a.com', 'https://b.com'] })
    );
  });

  it('normalizeCsp strips illegal domains; canonicalize matches header policy', () => {
    const dirty = {
      connectDomains: ['https://api.example.com', "https://evil.com; script-src 'unsafe-eval'"],
      resourceDomains: ['https://cdn.example.com', 'not-a-url']
    };
    const clean = normalizeCsp(dirty);
    assert.deepEqual(clean.connectDomains, ['https://api.example.com']);
    assert.deepEqual(clean.resourceDomains, ['https://cdn.example.com']);
    assert.equal(canonicalizeCsp(dirty), canonicalizeCsp(clean));
    assert.equal(buildCspHeader(dirty), buildCspHeader(clean));
  });
});
