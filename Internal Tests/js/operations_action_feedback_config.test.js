// Internal regression test (not deployed). Run from project root:
//   node "Internal Tests/js/operations_action_feedback_config.test.js"
// Operation "Actions Configuration" (operations/action_feedback_config/). Offline: no browser,
// no Cropin calls.
//  1. Switcher  - the option is admin-only (only meta-admin), Script Execution stays the default, and the
//                 operation lazy-loads exactly like Translation.
//  2. Routes    - /api/operations/action-feedback-config/*: allowlist, method guard, tenant guard,
//                 archive-body guard, upload-host guard, Excel build/read round trip.
//  3. Isolation - the operation does not touch script execution, Translation or Execution History.
//  4. Wiring    - page option + view container, files present and not git-ignored.
const fs = require('fs'); const path = require('path'); const assert = require('assert'); const vm = require('vm');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };

const OP = 'action_feedback_config';
const BASE = '/api/operations/action-feedback-config';

(async () => {
  // ------------------------------------------------------------------ 1. switcher: admin-only option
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
    const bar = mkEl('operation-bar');
    const tView = mkEl('operation-view-translation', ['operation-view', 'op-hidden']);
    const aView = mkEl('operation-view-action-feedback-config', ['operation-view', 'op-hidden']);
    const grid = mkEl('');
    const tFrame = mkEl('translation-frame');
    const aFrame = mkEl('action-feedback-config-frame');
    const options = { [OP]: { value: OP, hidden: true, disabled: true } };
    const select = {
      value: 'script_execution', handlers: {},
      addEventListener(t, f) { this.handlers[t] = f; },
      querySelector(sel) {
        const m = sel.match(/option\[value="([^"]+)"\]/);
        return m ? (options[m[1]] || null) : null;
      }
    };
    const workbench = { children: [bar, tView, aView, grid] };
    const els = {
      'workbench-view': workbench, 'operation-select': select,
      'translation-frame': tFrame, 'action-feedback-config-frame': aFrame
    };
    const winListeners = {}; const alerts = [];
    const ctx = {
      document: { getElementById: id => els[id] || null },
      alert: m => alerts.push(m), console,
      fetch: async () => ({ json: async () => ({}) })
    };
    ctx.window = ctx;
    ctx.location = { hostname: 'workbench.example', origin: 'https://workbench.example' };
    ctx.addEventListener = (t, f) => { winListeners[t] = f; };
    if (opts.userRoleType) ctx.userRoleType = opts.userRoleType;
    vm.createContext(ctx); vm.runInContext(switcherSrc, ctx);
    return { ctx, select, options, aView, aFrame, tView, grid, winListeners, alerts };
  };

  {
    // no role yet: the option stays hidden and cannot be selected
    const e = switcherEnv();
    const ops = e.ctx.QAOpsOperations;
    eq(e.select.value, 'script_execution', 'starts on Script Execution');
    ok(e.options[OP].hidden && e.options[OP].disabled, 'no role -> Actions Configuration hidden');
    eq(ops.selectOperation(OP), false, 'no role -> cannot select the admin-only operation');
    eq(ops.getCurrent(), 'script_execution', 'no role -> still on Script Execution');
    eq(e.aFrame.getAttribute('src'), null, 'no role -> operation page never loaded');
  }
  for (const role of ['meta-csm', 'meta-product', 'meta-other', 'cs-user']) {
    const e = switcherEnv();
    e.winListeners.message({ data: { userRoleType: role } });
    ok(e.options[OP].hidden && e.options[OP].disabled, `role "${role}" -> option stays hidden`);
    eq(e.ctx.QAOpsOperations.selectOperation(OP), false, `role "${role}" -> cannot select the operation`);
    eq(e.aFrame.getAttribute('src'), null, `role "${role}" -> operation page never loaded`);
  }
  {
    // admin: the option appears, selecting it lazy-loads the page and hides the workbench blocks
    const e = switcherEnv();
    e.winListeners.message({ data: { userRoleType: 'meta-admin' } });
    const ops = e.ctx.QAOpsOperations;
    ok(!e.options[OP].hidden && !e.options[OP].disabled, 'meta-admin -> option shown');
    eq(e.aFrame.getAttribute('src'), null, 'admin: page not loaded until selected');
    eq(ops.selectOperation(OP), true, 'meta-admin -> can select the operation');
    eq(ops.getCurrent(), OP, 'operation selected');
    eq(e.aFrame.getAttribute('src'), 'operations/action_feedback_config/action_feedback_config.html', 'page lazy-loaded on first use');
    ok(!e.aView.classList.contains('op-hidden'), 'operation view shown');
    ok(e.tView.classList.contains('op-hidden'), 'translation view stays hidden');
    ok(e.grid.classList.contains('op-hidden'), 'script-execution blocks hidden while the operation is open');
    // access removed while open -> back to Script Execution
    e.winListeners.message({ data: { userRoleType: 'meta-csm' } });
    eq(ops.getCurrent(), 'script_execution', 'role downgrade closes the admin-only operation');
    ok(e.options[OP].hidden, 'role downgrade hides the option again');
  }
  {
    // a run in progress still blocks switching (existing rule, unchanged)
    const e = switcherEnv();
    e.winListeners.message({ data: { userRoleType: 'meta-admin' } });
    e.ctx.isExecutionActive = true;
    eq(e.ctx.QAOpsOperations.selectOperation(OP), false, 'execution in progress blocks switching to the operation');
    eq(e.alerts.length, 1, 'execution-in-progress alert shown');
  }

  // ------------------------------------------------------------------ 2. backend routes
  const express = require(path.join(ROOT, 'node_modules', 'express'));
  const bodyParser = require(path.join(ROOT, 'node_modules', 'body-parser'));
  const { registerActionFeedbackConfigRoutes } = require(path.join(ROOT, 'operations', OP, OP + '_routes.js'));
  const app = express();
  app.use(bodyParser.json({ limit: '50mb' }));
  registerActionFeedbackConfigRoutes(app);
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const url = p => `http://127.0.0.1:${server.address().port}${BASE}${p}`;

  try {
    let res = await fetch(url('/environments'));
    const envs = await res.json();
    eq(envs.map(e => e.id), ['qa', 'uat', 'prod'], 'environments: QA, UAT, PROD');

    // allowlist: only the Health Action APIs are forwarded
    res = await fetch(url('/proxy/qa/demo/api/users'));
    eq(res.status, 403, 'a farm API outside the allowlist is refused');
    res = await fetch(url('/proxy/qa/demo/api/plan-types'), { method: 'DELETE' });
    eq(res.status, 405, 'a method the allowlist does not grant is refused');
    res = await fetch(url('/gallery/qa/demo/api/users'));
    eq(res.status, 403, 'a gallery API outside the allowlist is refused');

    // env / tenant guards
    res = await fetch(url('/proxy/nosuchenv/demo/api/plan-types'));
    eq(res.status, 400, 'unknown environment refused');
    res = await fetch(url('/proxy/qa/bad tenant/api/plan-types'));
    eq(res.status, 400, 'invalid tenant refused');

    // destructive calls: only Health Action data, one id at a time
    const archive = body => fetch(url('/proxy/qa/demo/api/plan-types/bulk/archive'),
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    eq((await archive([1, 2])).status, 400, 'archive refuses more than one plan type id');
    eq((await archive(['x'])).status, 400, 'archive refuses a non-numeric plan type id');
    eq((await archive([])).status, 400, 'archive refuses an empty id list');
    res = await fetch(url('/proxy/qa/demo/api/plans/bulk?ids=1,2'), { method: 'DELETE' });
    eq(res.status, 403, 'delete refuses more than one plan id');

    // signed-upload host guard
    res = await fetch(url('/upload?url=' + encodeURIComponent('https://evil.example.com/x')), { method: 'PUT', body: 'x' });
    eq(res.status, 403, 'upload to a non storage host refused');
    res = await fetch(url('/upload?url=' + encodeURIComponent('http://storage.googleapis.com/x')), { method: 'PUT', body: 'x' });
    eq(res.status, 403, 'upload over http refused');

    // Excel template: build then read back
    const spec = {
      sheets: [
        { name: 'Actions', rows: [['Stage', 'Indicator', 'Status', 'Plan Type', 'Title', 'Description', 'Images'], ['Germination', 'Crop Vigor', 'Critical', '', '', '', '']] },
        { name: 'Plan Types', rows: [['Plan Type', 'Id'], ['Spray form', '15101']] }
      ],
      lists: [{ sheet: 'Actions', col: 3, source: "'Plan Types'!$A$2:$A$2" }]
    };
    res = await fetch(url('/xlsx-build'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(spec) });
    eq(res.status, 200, 'the bulk template is built');
    const xlsx = Buffer.from(await res.arrayBuffer());
    ok(xlsx.length > 500 && xlsx[0] === 0x50 && xlsx[1] === 0x4b, 'the template is a zip (.xlsx)');
    res = await fetch(url('/xlsx'), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: xlsx });
    const sheets = await res.json();
    eq(sheets.map(s => s.name), ['Actions', 'Plan Types'], 'the template reads back with both sheets');
    eq(sheets[0].rows[1], ['Germination', 'Crop Vigor', 'Critical'], 'the prefilled row reads back');
    res = await fetch(url('/xlsx'), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('not an excel file') });
    eq(res.status, 400, 'a file that is not an .xlsx is refused');
  } finally {
    server.close();
  }

  // ------------------------------------------------------------------ 3. isolation
  const routesSrc = read(`operations/${OP}/${OP}_routes.js`);
  const pageSrc = read(`operations/${OP}/${OP}.js`);
  const bridgeSrc = read(`operations/${OP}/${OP}_bridge.js`);
  for (const [name, src] of [['routes', routesSrc], ['page', pageSrc], ['bridge', bridgeSrc]]) {
    ok(!/api\/scripts|runner_bridge|executor_v2|audit\/record|api\/audit/.test(src),
      `${name} never touches script execution or the audit trail`);
    ok(!/translation_|\/api\/operations\/translation/.test(src),
      `${name} uses none of the Translation operation's routes or storage keys`);
  }
  ok(!/\brequire\(['"]\.\.\//.test(routesSrc), 'routes do not require anything outside the operation folder');
  ok(read('operations/routes.js').includes('registerActionFeedbackConfigRoutes'), 'routes.js registers the operation');
  ok(read('operations/routes.js').includes('registerTranslationRoutes'), 'routes.js still registers Translation');
  ok(/const ADMIN_ROLE = 'meta-admin'/.test(switcherSrc), 'the admin role is still only meta-admin');
  ok(/adminOnly: true/.test(switcherSrc), 'the operation is declared admin-only in the switcher');

  // ------------------------------------------------------------------ 4. page wiring + files
  const page = read('createbulkdata.html');
  ok(/<option value="action_feedback_config" hidden disabled>Actions Configuration<\/option>/.test(page),
    'the dropdown option is present and hidden by default');
  ok(page.includes('id="operation-view-action-feedback-config"') && page.includes('id="action-feedback-config-frame"'),
    'the operation view container and iframe are present');
  ok(page.includes('<option value="script_execution" selected>Script Execution</option>'),
    'Script Execution is still the default option');
  ok(page.includes('<option value="translation">Translation</option>'), 'the Translation option is untouched');

  // ------------------------------------------------------------------ 4b. crop-stage day ranges
  // The real helper out of the page script: a stage runs until the day before the next SR stage starts.
  const pageSrcForFn = read(`operations/${OP}/${OP}.js`);
  const fnSrc = (pageSrcForFn.match(/function dayRangeLabel\(days, nextDays\) \{[\s\S]*?\n    \}/) || [])[0];
  ok(!!fnSrc, 'dayRangeLabel() found in the page script');
  const dayRangeLabel = new Function(`${fnSrc}; return dayRangeLabel;`)();
  // SR example for variety 3424001: Emergence 26, Tuber Initiation 44, Tuber Bulking 76
  eq(dayRangeLabel(26, 44), 'Day 26 to 43 after sowing', 'first stage ends the day before the next starts');
  eq(dayRangeLabel(44, 76), 'Day 44 to 75 after sowing', 'middle stage shows a range');
  eq(dayRangeLabel(76, undefined), 'Day 76 after sowing', 'the last stage has no end day');
  eq(dayRangeLabel(76, null), 'Day 76 after sowing', 'a successor without a day gives no end day');
  eq(dayRangeLabel(30, 30), 'Day 30 after sowing', 'a successor starting the same day gives no range');
  eq(dayRangeLabel(30, 20), 'Day 30 after sowing', 'an out-of-order successor gives no range');
  eq(dayRangeLabel(null, 44), '', 'a stage without a day shows nothing');
  eq(dayRangeLabel(0, 26), 'Day 0 to 25 after sowing', 'day 0 is a real start day, not "missing"');
  ok(/nextDays\[k\] = next\.days/.test(pageSrcForFn), 'the end day comes from the next SR stage, in GDD order');

  const html = read(`operations/${OP}/${OP}.html`);
  ok(html.includes(`${OP}_bridge.js`) && html.indexOf(`${OP}_bridge.js`) < html.indexOf(`${OP}.js"`),
    'the bridge loads before the page script');
  ok(html.includes('id="afc-no-access"') && html.includes('id="afc-shell"'), 'the page has an admin-only access gate');
  ok(/<button data-nav="crops">Action configuration<\/button>/.test(html), 'the variety tab is named "Action configuration"');
  ok(!/Crop Varieties/.test(html), 'the old "Crop Varieties" label is gone');
  ok(/<title>Actions Configuration /.test(html), 'the page title uses the new operation name');

  const files = [`operations/${OP}/${OP}.html`, `operations/${OP}/${OP}.js`,
    `operations/${OP}/${OP}_bridge.js`, `operations/${OP}/${OP}_routes.js`];
  for (const f of files) {
    ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
    let ignored = true;
    try { execFileSync('git', ['check-ignore', '-q', f], { cwd: ROOT }); } catch (e) { ignored = e.status === 0; }
    ok(!ignored, `${f} not git-ignored`);
  }

  console.log(`operations/action_feedback_config tests: all passed (${checks} checks)`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
