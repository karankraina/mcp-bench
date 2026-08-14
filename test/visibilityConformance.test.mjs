/**
 * Host-side visibility oracle for MCP Apps `_meta.ui.visibility`.
 * Spec: tools without "model" MUST NOT appear in the agent-facing tools/list.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isModelVisibleTool, isAppCallableTool } from '../lib/client/mcpAppsHostUtils.mjs';

/** Representative tool shapes for visibility filtering (no live server required). */
const FIXTURE_TOOLS = [
  {
    name: 'open_ui_tool',
    _meta: { ui: { visibility: ['model', 'app'], resourceUri: 'ui://example/app.html' } }
  },
  {
    name: 'app_only_refresh',
    _meta: { ui: { visibility: ['app'], resourceUri: 'ui://example/app.html' } }
  },
  {
    name: 'app_only_echo',
    _meta: { ui: { visibility: ['app'] } }
  },
  {
    name: 'model_only_tool',
    _meta: { ui: { visibility: ['model'] } }
  },
  {
    name: 'open_other_ui',
    _meta: { ui: { visibility: ['model', 'app'] } }
  }
];

describe('visibility conformance oracle', () => {
  it('excludes app-only tools from the model/agent list', () => {
    const modelVisible = FIXTURE_TOOLS.filter(isModelVisibleTool).map((t) => t.name);
    assert.ok(!modelVisible.includes('app_only_refresh'));
    assert.ok(!modelVisible.includes('app_only_echo'));
    assert.ok(modelVisible.includes('open_ui_tool'));
    assert.ok(modelVisible.includes('model_only_tool'));
    assert.ok(modelVisible.includes('open_other_ui'));
  });

  it('keeps app-only tools app-callable and model-only not app-callable', () => {
    const refresh = FIXTURE_TOOLS.find((t) => t.name === 'app_only_refresh');
    const modelOnly = FIXTURE_TOOLS.find((t) => t.name === 'model_only_tool');
    assert.equal(isAppCallableTool(refresh), true);
    assert.equal(isModelVisibleTool(refresh), false);
    assert.equal(isAppCallableTool(modelOnly), false);
    assert.equal(isModelVisibleTool(modelOnly), true);
  });
});
