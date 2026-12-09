// Internal regression test (not deployed). Run from project root: node "Internal Tests/js/ai_provider_switch.test.js"
// AI source dropdown (script_management_v2.js loadAiProvider/saveAiProvider + script_management.html).
// The switch is MANUAL: the tool never fails over between providers, so the dropdown must always show
// which provider is actually selected. Covers: options built in PROVIDERS order with readiness marks,
// the active provider pre-selected, a rejected switch reverting the dropdown, and a dead endpoint
// degrading visibly instead of silently leaving a stale selection.
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script_management_v2.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'script_management.html'), 'utf8');
const slice = (a, b) => { const s = src.indexOf(a); assert.ok(s >= 0, 'missing ' + a); const e = src.indexOf(b, s); assert.ok(e > s, 'missing ' + b); return src.slice(s, e); };

let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; };

// --- the control exists and is wired ---
ok(/<select[^>]*id="aiProviderSelect"/.test(html), 'aiProviderSelect exists in script_management.html');
ok(/id="aiProviderSelect"[^>]*onchange="saveAiProvider\(\)"/.test(html), 'dropdown calls saveAiProvider on change');
ok(/loadAiProvider\(\);/.test(src.slice(0, src.indexOf('async function loadAiProvider'))),
  'loadAiProvider is called on page init');

// --- stub DOM ---
const mkOption = () => ({ value: '', textContent: '', title: '' });
const sel = { id: 'aiProviderSelect', value: '', innerHTML: '', style: {}, options: [],
  appendChild(o) { this.options.push(o); } };
global.document = {
  getElementById: id => (id === 'aiProviderSelect' ? sel : null),
  createElement: () => mkOption(),
};
let alerted = null;
global.alert = m => { alerted = m; };
global.window = {};
global.console = console;

let getPayload, postStatus, postPayload, lastPost;
global.fetch = async (url, opts) => {
  if (!opts || opts.method !== 'POST') {
    if (getPayload === 'boom') throw new Error('network down');
    return { ok: true, json: async () => getPayload };
  }
  lastPost = JSON.parse(opts.body);
  return { ok: postStatus === 200, json: async () => postPayload };
};

eval(slice('async function loadAiProvider', 'async function generateScriptFromSteps') +
  '\nglobal.loadAiProvider = loadAiProvider; global.saveAiProvider = saveAiProvider;');

const PROVIDERS = ['gemini_1', 'gemini_2', 'claude_cli', 'claude_api'];
const status = (active, ready) => ({
  active,
  providers: {
    gemini_1: { ready: ready[0], label: 'Gemini-1 (Google_Script_creation_API_1)', model: 'gemini-flash-lite-latest' },
    gemini_2: { ready: ready[1], label: 'Gemini-2 (Google_Script_creation_API_2)', model: 'gemini-flash-lite-latest' },
    claude_cli: { ready: ready[2], label: 'Claude CLI (subscription)', model: 'claude-opus-5-5' },
    claude_api: { ready: ready[3], label: 'Claude API (credits)', model: 'claude-opus-5-5' },
  },
});

(async () => {
  // 1. All four providers listed, in order, with the active one selected
  getPayload = status('gemini_1', [true, false, true, true]);
  await loadAiProvider();
  assert.deepStrictEqual(sel.options.map(o => o.value), PROVIDERS, 'all four providers, in order'); checks++;
  ok(sel.value === 'gemini_1', 'active provider pre-selected');
  ok(sel.options[0].textContent.startsWith('\u2713'), 'configured provider marked ready');
  ok(sel.options[1].textContent.startsWith('\u26a0'), 'unconfigured provider marked not-ready');
  ok(sel.options[1].textContent.includes('Google_Script_creation_API_2'), 'label names the secrets field to fill');
  ok(sel.style.borderColor === '#334155', 'normal border when the active provider is ready');

  // 2. Switching to the fallback key posts exactly that provider
  sel.options = []; getPayload = status('gemini_2', [true, true, true, true]);
  postStatus = 200; postPayload = { success: true, provider: 'gemini_2' };
  sel.value = 'gemini_2';
  await saveAiProvider();
  assert.deepStrictEqual(lastPost, { provider: 'gemini_2' }, 'posts the selected provider'); checks++;
  ok(sel.value === 'gemini_2' && window.currentAiProvider === 'gemini_2', 'selection kept after a successful switch');

  // 3. Selecting an unconfigured provider is allowed but flagged (no silent failover)
  sel.options = []; getPayload = status('gemini_2', [true, false, true, true]);
  await loadAiProvider();
  ok(sel.style.borderColor === '#f59e0b', 'active-but-unconfigured provider is flagged amber');

  // 4. A rejected switch reverts the dropdown, so it never lies about what will run
  sel.options = []; getPayload = status('gemini_1', [true, true, true, true]);
  await loadAiProvider();
  postStatus = 400; postPayload = { error: 'Unknown provider. Expected one of: ' + PROVIDERS.join(', ') };
  sel.value = 'gemini_2'; alerted = null;
  await saveAiProvider();
  ok(/Unknown provider/.test(alerted || ''), 'rejection surfaced to the user');
  ok(sel.value === 'gemini_1', 'dropdown reverted to the provider still in force');

  // 5. Dead endpoint: visibly unavailable, never a stale pick
  sel.options = []; getPayload = 'boom';
  await loadAiProvider();
  ok(sel.innerHTML.includes('Unavailable') && sel.style.borderColor === '#ef4444',
    'endpoint failure is visible, not silent');

  console.log(`AI provider switch tests: all passed (${checks} checks)`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
