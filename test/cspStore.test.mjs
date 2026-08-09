import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { putCsp, takeCsp, parseHostOrigin } = require('../lib/server/cspStore.js');

const ORIGIN = 'http://localhost:4000';

describe('cspStore', () => {
  it('requires sessionId and hostOrigin to mint', () => {
    assert.throws(() => putCsp({ connectDomains: ['https://a.example'] }), /sessionId/);
    assert.throws(
      () => putCsp({ connectDomains: ['https://a.example'] }, 'sess-1'),
      /hostOrigin/
    );
  });

  it('one-shot consume with matching session and hostOrigin', () => {
    const token = putCsp({ connectDomains: ['https://a.example'] }, 'sess-1', ORIGIN);
    const first = takeCsp(token, 'sess-1', ORIGIN);
    assert.deepEqual(first.connectDomains, ['https://a.example']);
    assert.equal(takeCsp(token, 'sess-1', ORIGIN), undefined);
  });

  it('rejects consume without sessionId without burning token', () => {
    const token = putCsp({ connectDomains: ['https://a.example'] }, 'sess-1', ORIGIN);
    assert.equal(takeCsp(token), undefined);
    assert.deepEqual(takeCsp(token, 'sess-1', ORIGIN).connectDomains, ['https://a.example']);
  });

  it('rejects consume with mismatched sessionId without burning token', () => {
    const token = putCsp({ connectDomains: ['https://a.example'] }, 'sess-1', ORIGIN);
    assert.equal(takeCsp(token, 'sess-other', ORIGIN), undefined);
    assert.deepEqual(takeCsp(token, 'sess-1', ORIGIN).connectDomains, ['https://a.example']);
  });

  it('rejects consume with mismatched hostOrigin without burning token', () => {
    const token = putCsp({ connectDomains: ['https://a.example'] }, 'sess-1', ORIGIN);
    assert.equal(takeCsp(token, 'sess-1', 'http://evil.example'), undefined);
    assert.deepEqual(takeCsp(token, 'sess-1', ORIGIN).connectDomains, ['https://a.example']);
  });

  it('parseHostOrigin accepts http(s) origins only', () => {
    assert.equal(parseHostOrigin('http://192.168.1.10:4000'), 'http://192.168.1.10:4000');
    assert.equal(parseHostOrigin('https://example.com/path'), 'https://example.com');
    assert.equal(parseHostOrigin('javascript:alert(1)'), null);
    assert.equal(parseHostOrigin(''), null);
  });
});
