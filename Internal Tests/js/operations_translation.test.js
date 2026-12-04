// Internal regression test (not deployed). Run from project root: node "Internal Tests/js/operations_translation.test.js"
// Operations dropdown + Translation operation (operations/). Offline: no browser, no Cropin calls.
//  1. Replica   - operations/translation/{translation.html,translation.js} == spec Appendix A/B (SOP/TRANSLATION_SPEC.md)
//                 except the allowed adaptations and [QA-Ops] history hooks.
//  2. Roles     - one rule everywhere: only meta-admin is admin (team dropdown, history API, translation Meta access).
//  3. Switcher  - Script Execution is the default, other operations lazy-load, never toggles script.js's .hidden.
//  4. Bridge    - Cloud-only for non-admins, Meta session dropped, history payload.
//  5. Route     - POST /api/operations/translation/audit validation + record shape.
//  6. History   - Operation filter (records without `operation` = Script Execution).
//  7. Deploy    - operations/ is in sync_links.py and publish_release.py, page wiring present.
const fs = require('fs'); const path = require('path'); const assert = require('assert'); const vm = require('vm');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; }; const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

(async () => {
  // ------------------------------------------------------------------ 1. replica
  const spec = read('SOP/TRANSLATION_SPEC.md');
  const blocks = [...spec.matchAll(/````(?:html|javascript)\n([\s\S]*?)````/g)].map(m => m[1].trimEnd());
  eq(blocks.length, 2, 'spec has Appendix A (html) and B (js)');

  const html = read('operations/translation/translation.html')
    .split('\n').filter(l => !/^\s*<!-- \[QA-Ops\]/.test(l)).join('\n')
    .replace('href="../../logo.png"', 'href="/static/images/logo.png"')
    .replace('onclick="qaopsTranslationBack()"', `onclick="window.location.href='/'"`)
    .replace('    <script src="translation_bridge.js"></script>\n    <script src="translation.js"></script>',
             '    <script src="/static/js/translation.js?v=3.2"></script>')
    .trimEnd();
  eq(html, blocks[0], 'translation.html differs from spec Appendix A beyond the allowed adaptations');

  const js = read('operations/translation/translation.js')
    .split('\n')
    .filter(l => !/^\/\/( \[QA-Ops\]|\s*$|\s(Appendix B|\.ok \/ \.fail|can be stored))/.test(l) || /^\/\/ (──|Persists|401 from)/.test(l))
    .filter(l => !/^\s*(const qaAudit = qaopsAuditBegin|qaAudit\.(ok|fail)\(|return \{ blob, filename: a\.download \}|return null; \/\/ \[QA-Ops\])/.test(l))
    .join('\n')
    .replace(/qaAudit\.fail\('401 Unauthorized'\); /g, '')
    .replace(/const qaFile = await triggerInternalDownload/g, 'await triggerInternalDownload')
    .trimEnd();
  eq(js, blocks[1].trimEnd(), 'translation.js differs from spec Appendix B beyond the [QA-Ops] hooks');

  // ------------------------------------------------------------------ 2a. team dropdown role rule (script.js)
  const scriptSrc = read('script.js');
  const fnSrc = scriptSrc.slice(scriptSrc.indexOf('function applyRoleBasedDropdown'), scriptSrc.indexOf('// Load Env URLs on start'));
  const mkSelect = () => {
    const qa = { hidden: true, disabled: true };
    return { qa, value: '', changes: 0, querySelector: () => qa, dispatchEvent() { this.changes++; } };
  };
  const roleCase = role => {
    const select = mkSelect();
    const ctx = { elements: { dataNeededForSelect: select }, document: { getElementById: () => select }, Event: class { constructor(t) { this.type = t; } } };
    vm.createContext(ctx); vm.runInContext(fnSrc + '\napplyRoleBasedDropdown(' + JSON.stringify(role) + ');', ctx);
    return select;
  };
  const admin = roleCase('meta-admin');
  ok(!admin.qa.hidden && !admin.qa.disabled && admin.value === '' && admin.changes === 0, 'meta-admin sees both teams, nothing auto-selected');
  for (const role of ['meta-csm', 'meta-product', 'meta-unknown']) {
    const s = roleCase(role);
    ok(s.qa.hidden && s.qa.disabled && s.value === 'cs_team' && s.changes === 1, `${role} -> CS Team only`);
  }
  const page = read('createbulkdata.html');
  ok(page.includes('<option value="qa_team" hidden disabled>QA Team</option>'), 'QA Team hidden by default (no role = CS only)');

  // ------------------------------------------------------------------ 2b. history API role rule (backend/api.js)
  const auditRecords = [
    { id: 1, team: 'cs_team', dateTime: '2026-01-01T00:00:00Z' },
    { id: 2, team: 'qa_team', dateTime: '2026-01-02T00:00:00Z' },
    { id: 3, team: 'cs_team', operation: 'translation', dateTime: '2026-01-03T00:00:00Z' }
  ];
  const realExists = fs.existsSync, realRead = fs.readFileSync;
  fs.existsSync = p => String(p).endsWith('audittrail_local.json') ? true : realExists(p);
  fs.readFileSync = (p, ...a) => String(p).endsWith('audittrail_local.json')
    ? JSON.stringify({ version: 1, records: auditRecords }) : realRead(p, ...a);
  const routes = {};
  const app = {
    get: (p, h) => { routes['GET ' + p] = h; }, post: (p, h) => { routes['POST ' + p] = h; },
    put() {}, delete() {}, use() {}
  };
  require(path.join(ROOT, 'backend', 'api.js'))(app);
  ok(typeof routes['POST /api/operations/translation/audit'] === 'function', 'translation audit route registered via api.js');
  ok(typeof routes['POST /api/audit/record'] === 'function', 'existing script audit route still registered');
  const history = role => new Promise(resolve => {
    routes['GET /api/audit/history']({ query: { role, isLocal: 'true' } }, { status() { return this; }, json: b => resolve(b.records.map(r => r.id)) });
  });
  eq(await history('meta-admin'), [3, 2, 1], 'admin sees all teams');
  for (const role of ['', 'meta-csm', 'meta-product', 'meta-other']) {
    eq(await history(role), [3, 1], `role "${role}" sees CS Team records only`);
  }
  fs.existsSync = realExists; fs.readFileSync = realRead;

  // ------------------------------------------------------------------ 3. operation switcher
  const switcherSrc = read('operations/operation_switcher.js');
  const mkEl = (id, classes = []) => {
    const set = new Set(classes); const attrs = {}; const posted = [];
    return {
      id, attrs, posted,
      classList: { toggle(c, on) { on ? set.add(c) : set.delete(c); }, contains: c => set.has(c), add: c => set.add(c) },
      getAttribute: k => (k in attrs ? attrs[k] : null), setAttribute(k, v) { attrs[k] = v; },
      contentWindow: { postMessage: (m, o) => posted.push([m, o]) }
    };
  };
  const switcherEnv = (opts = {}) => {
    const bar = mkEl('operation-bar'); const view = mkEl('operation-view-translation', ['operation-view', 'op-hidden']);
    const grid = mkEl(''); const results = mkEl('results-section', ['results-section', 'hidden']);
    const frame = mkEl('translation-frame');
    const select = { value: 'translation', handlers: {}, addEventListener(t, f) { this.handlers[t] = f; } };
    const workbench = { children: [bar, view, grid, results] };
    const els = { 'workbench-view': workbench, 'operation-select': select, 'translation-frame': frame };
    const winListeners = {}; const alerts = []; const fetched = [];
    const ctx = {
      document: { getElementById: id => els[id] || null },
      alert: m => alerts.push(m), console,
      fetch: async u => { fetched.push(u); return { json: async () => (opts.envUrls || {}) }; }
    };
    ctx.window = ctx;
    ctx.location = { hostname: opts.hostname || 'workbench.example', origin: 'https://workbench.example' };
    ctx.addEventListener = (t, f) => { winListeners[t] = f; };
    if (opts.userRoleType) ctx.userRoleType = opts.userRoleType;
    vm.createContext(ctx); vm.runInContext(switcherSrc, ctx);
    return { ctx, select, view, grid, results, frame, winListeners, alerts, fetched };
  };
  {
    const e = switcherEnv();
    const ops = e.ctx.QAOpsOperations;
    ok(e.select.value === 'script_execution' && ops.getCurrent() === 'script_execution', 'always starts on Script Execution');
    ok(e.view.classList.contains('op-hidden') && !e.grid.classList.contains('op-hidden'), 'translation hidden, workbench shown');
    ok(e.frame.getAttribute('src') === null, 'translation page not loaded until selected');
    ok(e.fetched.length === 0, 'no local-role fetch outside localhost');
    ok(!ops.isAdmin(), 'no role -> not admin');

    e.select.value = 'translation'; e.select.handlers.change();
    ok(e.grid.classList.contains('op-hidden') && e.results.classList.contains('op-hidden') && !e.view.classList.contains('op-hidden'), 'translation shown, workbench hidden');
    ok(e.frame.getAttribute('src') === 'operations/translation/translation.html', 'translation lazy-loaded');
    ok(e.results.classList.contains('hidden'), "script.js's own .hidden state untouched");

    e.ctx.isExecutionActive = true;
    ok(ops.selectOperation('script_execution') === false && e.alerts.length === 1 && e.select.value === 'translation', 'switch blocked while executing');
    e.ctx.isExecutionActive = false;
    ops.selectOperation('script_execution');
    ok(!e.grid.classList.contains('op-hidden') && e.view.classList.contains('op-hidden') && e.results.classList.contains('hidden'), 'back to Script Execution, results still script-controlled');

    e.winListeners.message({ data: { userRoleType: 'meta-product', userName: 'CS User' } });
    ok(!ops.isAdmin() && ops.getUserName() === 'CS User', 'meta-product is a normal user');
    e.winListeners.message({ data: { userRoleType: 'meta-admin' } });
    ok(ops.isAdmin(), 'meta-admin is admin');
    ok(e.frame.posted.some(([m, o]) => m.type === 'qaops:access-changed' && o === 'https://workbench.example'), 'loaded frame told to re-check access');
    ok(ops.selectOperation('nonsense') && ops.getCurrent() === 'script_execution', 'unknown operation falls back to Script Execution');
  }
  {
    const e = switcherEnv({ userRoleType: 'meta-admin' });
    ok(e.ctx.QAOpsOperations.isAdmin(), 'falls back to the role script.js already captured');
  }
  {
    const e = switcherEnv({ hostname: 'localhost', envUrls: { local_role: 'meta-admin', local_user: 'Local User' } });
    await tick();
    ok(e.fetched[0] === '/api/env-urls' && e.ctx.QAOpsOperations.isAdmin() && e.ctx.QAOpsOperations.getUserName() === 'Local User', 'local_role/local_user applied on localhost');
  }

  // ------------------------------------------------------------------ 4. translation bridge
  const bridgeSrc = read('operations/translation/translation_bridge.js');
  const bridgeEnv = ({ admin, storage = {}, hasParent = true }) => {
    const ls = new Map(Object.entries(storage));
    const metaOpt = { hidden: false, disabled: false };
    const select = { value: storage.translation_logintype || 'cloud', changes: 0, querySelector: () => metaOpt, dispatchEvent() { this.changes++; } };
    const els = { 'login-type': select, 'meta-tenant': { value: ' meta-tenant-x ' } };
    const docListeners = {}; const fetched = []; const parentOps = { selected: null };
    Object.assign(parentOps, { isAdmin: () => admin.value, getUserName: () => 'Portal User', selectOperation: op => { parentOps.selected = op; } });
    const win = { location: { hostname: 'localhost', origin: 'http://localhost:3001', href: '' }, listeners: {} };
    win.addEventListener = (t, f) => { win.listeners[t] = f; };
    if (hasParent) win.parent = { QAOpsOperations: parentOps };
    const ctx = {
      window: win, console,
      localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) },
      document: { getElementById: id => els[id] || null, addEventListener: (t, f) => { (docListeners[t] = docListeners[t] || []).push(f); } },
      fetch: async (u, o) => { fetched.push([u, JSON.parse(o.body)]); return { ok: true }; },
      FileReader: class { readAsDataURL(b) { this.onload({ target: { result: 'data:x;base64,' + Buffer.from(b._text || '').toString('base64') } }); } },
      Blob: class { constructor(parts) { this._text = parts.join(''); } },
      Event: class { constructor(t) { this.type = t; } }
    };
    vm.createContext(ctx); vm.runInContext(bridgeSrc, ctx);
    docListeners.DOMContentLoaded.forEach(f => f());
    return { win, ls, metaOpt, select, fetched, parentOps, docListeners };
  };
  const metaSession = { translation_token: 't', translation_logintype: 'meta', translation_env: 'QA', translation_username: 'u' };
  {
    const b = bridgeEnv({ admin: { value: false }, storage: { ...metaSession } });
    ok(b.ls.size === 0, 'non-admin: saved Meta session cleared before translation.js restores it');
    ok(b.metaOpt.hidden && b.metaOpt.disabled, 'non-admin: Meta login hidden (Cloud only)');
    ok(b.select.value === 'cloud', 'non-admin: login type forced to Cloud');
    // Meta login click blocked even if the option was re-enabled by hand
    b.select.value = 'meta'; let stopped = false;
    b.docListeners.click[0]({ target: { closest: s => (s === '#login-btn' ? {} : null) }, preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
    ok(stopped && b.select.value === 'cloud', 'non-admin: Meta login attempt blocked');
    b.win.qaopsTranslationBack();
    ok(b.parentOps.selected === 'script_execution', 'Back returns to Script Execution');
  }
  {
    const role = { value: true };
    const b = bridgeEnv({ admin: role, storage: { ...metaSession } });
    ok(b.ls.get('translation_logintype') === 'meta' && !b.metaOpt.hidden && !b.metaOpt.disabled, 'admin: Meta session kept, Meta option visible');
    let loggedOut = 0; b.win.doLogout = () => { loggedOut++; b.ls.clear(); };
    role.value = false; b.win.listeners.message({ origin: 'http://localhost:3001', data: { type: 'qaops:access-changed' } });
    ok(loggedOut === 1 && b.metaOpt.hidden, 'access removed while in Meta -> logged out, Meta hidden');
    b.win.listeners.message({ origin: 'https://evil.example', data: { type: 'qaops:access-changed' } });
    ok(loggedOut === 1, 'messages from other origins ignored');
  }
  {
    const b = bridgeEnv({ admin: { value: false }, storage: { translation_logintype: 'cloud', translation_tenant: 'acme', translation_env: 'QA', translation_username: 'cs.user' } });
    const ctxA = b.win.qaopsAuditBegin('cloud_upload_template', { inputFile: { name: 'labels.xlsx', _text: 'abc' } });
    b.ls.clear(); // a 401 clears the session before the outcome is known
    ctxA.ok({ responseText: '{"ok":1}' }); ctxA.fail('ignored second call');
    await tick();
    eq(b.fetched.length, 1, 'one history record per action');
    const [url, p] = b.fetched[0];
    ok(url === '/api/operations/translation/audit', 'posts to the translation audit route');
    eq([p.action, p.loginType, p.team, p.tenant, p.loginUser, p.environment, p.user, p.success, p.isLocal],
       ['cloud_upload_template', 'Cloud', 'cs_team', 'acme', 'cs.user', 'QA', 'Portal User', true, true], 'payload context captured at start');
    eq([p.inputFileName, p.inputFileBase64, p.outputFileName], ['labels.xlsx', 'YWJj', 'labels_response.json'], 'uploaded file + response stored');

    const ctxB = b.win.qaopsAuditBegin('cloud_download_template');
    ctxB.fail('API failed: 500');
    await tick();
    const pB = b.fetched[1][1];
    ok(pB.success === false && pB.errorMessage === 'API failed: 500' && pB.outputFileName === null, 'failure recorded with error');

    const ctxC = b.win.qaopsAuditBegin('cloud_download_template');
    ctxC.ok({ output: { blob: { _text: 'xlsx' }, filename: 'QA_acme.xlsx' } });
    await tick();
    eq([b.fetched[2][1].outputFileName, b.fetched[2][1].outputFileBase64], ['QA_acme.xlsx', Buffer.from('xlsx').toString('base64')], 'downloaded file stored');
  }
  {
    const b = bridgeEnv({ admin: { value: true }, storage: { ...metaSession } });
    b.win.qaopsAuditBegin('meta_download_translated', { translationId: '42' }).ok({ output: null });
    await tick();
    const p = b.fetched[0][1];
    eq([p.team, p.loginType, p.tenant, p.translationId, p.outputFileName], ['qa_team', 'Meta', 'meta-tenant-x', '42', null], 'admin Meta record (no file on new-tab fallback)');
  }

  // ------------------------------------------------------------------ 5. backend route
  const tr = require(path.join(ROOT, 'operations', 'translation', 'translation_routes.js'));
  const saved = []; let trail = { version: 1, records: [] };
  const fakeAudit = {
    saveAuditFile: async (team, type, name) => { saved.push([team, type, name]); return `/store/${team}/${type}/${name}`; },
    readAuditTrail: async () => trail, writeAuditTrail: async (isLocal, t) => { trail = t; }
  };
  const trRoutes = {};
  tr.registerTranslationRoutes({ post: (p, h) => { trRoutes[p] = h; } }, fakeAudit);
  const post = body => new Promise(resolve => {
    trRoutes['/api/operations/translation/audit']({ body }, { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve([this.code, b]); } });
  });
  eq((await post({ action: 'nope', loginType: 'Cloud', team: 'cs_team' }))[0], 400, 'unknown action rejected');
  eq((await post({ action: 'cloud_upload_template', loginType: 'Meta', team: 'qa_team' }))[0], 400, 'loginType must match action');
  eq((await post({ action: 'meta_download_template', loginType: 'Meta', team: 'cs_team' }))[0], 400, 'Meta is admin (qa_team) only');
  eq((await post({ action: 'cloud_upload_template', loginType: 'Cloud', team: 'admins' }))[0], 400, 'invalid team rejected');
  ok(saved.length === 0 && trail.records.length === 0, 'nothing stored for rejected requests');
  const [code] = await post({
    action: 'cloud_upload_template', loginType: 'Cloud', team: 'cs_team', user: 'U', tenant: 'acme', loginUser: 'cs.user',
    environment: 'QA', success: true, executionTime: '1.2s', inputFileName: 'labels.xlsx', inputFileBase64: 'YWJj',
    outputFileName: 'labels_response.json', outputFileBase64: 'e30='
  });
  eq(code, 200, 'valid Cloud record accepted');
  eq(saved, [['cs_team', 'input', 'labels.xlsx'], ['cs_team', 'output', 'labels_response.json']], 'files saved in the same team Inputs/Outputs storage as scripts');
  const rec = trail.records[0];
  eq([rec.operation, rec.script, rec.team, rec.passCount, rec.failCount, rec.inputFile, rec.outputFile, rec.errorMessage, rec.preReqChecked],
     ['translation', 'Translation · Cloud · Upload Corrected Translation', 'cs_team', 1, 0, '/store/cs_team/input/labels.xlsx', '/store/cs_team/output/labels_response.json', '', false], 'record shape');
  await post({ action: 'meta_download_template', loginType: 'Meta', team: 'qa_team', success: false, errorMessage: 'API failed: 500' });
  eq([trail.records[1].passCount, trail.records[1].failCount, trail.records[1].errorMessage, trail.records[1].outputFile], [0, 1, 'API failed: 500', null], 'failed Meta record');

  // ------------------------------------------------------------------ 6. execution history operation filter
  const ehCtx = { window: {}, console, document: { getElementById: () => null } };
  ehCtx.window = ehCtx; vm.createContext(ehCtx);
  vm.runInContext(read('components/execution_history.js'), ehCtx);
  const EH = ehCtx.ExecutionHistoryManager;
  const filterEls = { '#eh-filter-operation': { value: '' } };
  const tbody = { innerHTML: '' };
  const eh = Object.create(EH.prototype);
  eh.container = { querySelector: s => (s === '#eh-tbody' ? tbody : (filterEls[s] || null)), querySelectorAll: () => [] };
  eh.sortKey = 'dateTime'; eh.sortDir = 'desc';
  eh.allRecords = [
    { user: 'A', team: 'cs_team', script: 'Add_Farmer', inputFile: '/si', outputFile: '/so', dateTime: '2026-01-01T00:00:00Z' },
    { user: 'B', team: 'cs_team', script: 'Translation · Cloud · Download Translation Template', operation: 'translation',
      environment: 'QA', errorMessage: 'API failed: 500', inputFile: '/i', outputFile: '/o', dateTime: '2026-01-02T00:00:00Z' }
  ];
  eh._applyFilters(); eq(eh.filteredRecords.length, 2, 'All Operations shows both');
  filterEls['#eh-filter-operation'].value = 'script_execution'; eh._applyFilters();
  eq(eh.filteredRecords.map(r => r.user), ['A'], 'records without operation = Script Execution');
  filterEls['#eh-filter-operation'].value = 'translation'; eh._applyFilters();
  eq(eh.filteredRecords.map(r => r.user), ['B'], 'Translation filter');
  eh._renderRows();
  ok(tbody.innerHTML.includes('📥 Uploaded File') && tbody.innerHTML.includes('API failed: 500') && tbody.innerHTML.includes('QA'), 'translation row shows files, env, error');
  filterEls['#eh-filter-operation'].value = 'script_execution'; eh._applyFilters(); eh._renderRows();
  ok(tbody.innerHTML.includes('📥 Template') && !tbody.innerHTML.includes('Uploaded File'), 'script rows render as before');

  // History is common: no automatic Operation filter, whichever operation is selected
  ok(typeof eh._presetOperationFilter === 'undefined', 'no automatic operation preset');
  filterEls['#eh-filter-operation'].value = '';
  for (const current of ['translation', 'script_execution']) {
    ehCtx.QAOpsOperations = { getCurrent: () => current };
    const loadSrc = EH.prototype._loadRecords.toString();
    ok(!/QAOpsOperations|eh-filter-operation/.test(loadSrc), `loading history from ${current} does not touch the Operation filter`);
    eh._applyFilters();
    eq(eh.filteredRecords.length, 2, `opened from ${current}: all records shown`);
  }

  // ------------------------------------------------------------------ 7. deployment + page wiring
  ok(/FOLDERS = \[[^\]]*'operations'[^\]]*\]/.test(read('sync_links.py')), "sync_links.py (sync_push.bat) copies operations/");
  ok(/INCLUDE_PATHS = \[[\s\S]*?"operations"[\s\S]*?\]/.test(read('publish_release.py')), 'publish_release.py copies operations/');
  ok(page.includes('<script src="operations/operation_switcher.js"></script>') && page.includes('href="operations/operations.css"'), 'page loads operation files');
  ok(page.includes('<option value="script_execution" selected>Script Execution</option>'), 'Script Execution is the default option');
  const files = ['operations/routes.js', 'operations/operation_switcher.js', 'operations/operations.css',
    'operations/translation/translation.html', 'operations/translation/translation.js',
    'operations/translation/translation_bridge.js', 'operations/translation/translation_routes.js'];
  for (const f of files) {
    let ignored = true;
    try { execFileSync('git', ['check-ignore', '-q', f], { cwd: ROOT }); } catch (e) { ignored = e.status === 0; }
    ok(!ignored, `${f} not git-ignored`);
  }

  console.log(`operations/translation tests: all passed (${checks} checks)`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
