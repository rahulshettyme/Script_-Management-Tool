// Internal regression test (not deployed). Run from project root: node "Internal Tests/js/results_export_columns.test.js"
// Bulk page Excel export: loads the real loadCustomScripts + _getOrderedSheet from script.js (stubbed fetch/XLSX,
// real System/scripts_registry.json) and checks that declared Status/Response columns survive the export.
// Regression for: "Add or Update Farmer Additional Attributes" export returned the imported template (no Status/Response).
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
const slice = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker); assert.ok(s >= 0, 'missing ' + startMarker);
  const e = src.indexOf(endMarker, s); assert.ok(e > s, 'missing end ' + endMarker);
  return src.slice(s, e);
};
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'System', 'scripts_registry.json'), 'utf8'));

// --- stubs ---
let sheet = null;
global.XLSX = { utils: { json_to_sheet: (data, opts) => (sheet = { data, header: (opts && opts.header) || null }) } };
global.TEMPLATES = {}; global.TEAM_SCRIPTS = { qa_team: [], cs_team: [] }; global.elements = {};
global.fetch = async () => ({ json: async () => registry });
const quiet = console.log; console.log = () => {};
eval(slice('async function loadCustomScripts', '// Call on load') + '\nglobal.loadCustomScripts = loadCustomScripts;');
eval(slice('function _getOrderedSheet', 'function _doXlsxDownload') + '\nglobal._getOrderedSheet = _getOrderedSheet;');

const exportHeaders = (tpl, rows) => { sheet = null; _getOrderedSheet(rows, tpl); return sheet.header; };
let checks = 0; const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

(async () => {
  await loadCustomScripts();
  console.log = quiet;

  // 1. The reported script: Status/Response kept, additional attribute columns kept,
  //    order input -> extra (additional attributes) -> result columns (Status, Response) last
  const farmer = TEMPLATES['Add or Update Farmer Additional Attributes'];
  ok(farmer, 'farmer additional attributes template loaded');
  const row = { 'Farmer Name': 'A', 'Farmer ID': 1, myAttr: 'x', Status: 'Fail', Response: 'API Error (400)' };
  assert.deepStrictEqual(exportHeaders(farmer, [row]), ['Farmer Name', 'Farmer ID', 'myAttr', 'Status', 'Response']); checks++;
  ok(sheet.data[0].Status === 'Fail' && sheet.data[0].Response === 'API Error (400)', 'values exported');

  // 1b. Non-result declared outputs keep their place before extras; Status/Response still last
  const mixed = { inputColumns: ['In'], outputColumns: ['Status', 'New ID', 'Response'] };
  assert.deepStrictEqual(exportHeaders(mixed, [{ Response: 'r', extra: 1, 'New ID': 7, In: 'a', Status: 'Pass' }]),
    ['In', 'New ID', 'extra', 'Status', 'Response']); checks++;

  // 1c. Status declared as an INPUT column stays in its input position
  const statusInput = { inputColumns: ['Status', 'Id'], outputColumns: ['Response'] };
  assert.deepStrictEqual(exportHeaders(statusInput, [{ Id: 1, Status: 'Active', Response: 'r', extra: 2 }]),
    ['Status', 'Id', 'extra', 'Response']); checks++;

  // 2. Template carries declared columns
  ok(Array.isArray(farmer.inputColumns) && farmer.inputColumns.length === 2, 'inputColumns populated');
  assert.deepStrictEqual(farmer.outputColumns, ['Status', 'Response']); checks++;

  // 3. excelMapping-only declaration (Close CA declares Status/Response only in outputConfig.excelMapping)
  const closeCa = TEMPLATES['Close CA'];
  if (closeCa) {
    const em = ((closeCa.outputConfig || {}).excelMapping || []).map(m => m.colName);
    const h = exportHeaders(closeCa, [{ 'CA ID': 5, Status: 'Pass', Response: 'ok' }]);
    em.filter(c => c === 'Status' || c === 'Response').forEach(c => ok(h.includes(c), 'Close CA keeps ' + c));
  }

  // 4. Undeclared engine keys are still filtered (existing behaviour unchanged)
  const h2 = exportHeaders(farmer, [{ 'Farmer Name': 'A', 'Farmer ID': 1, status: 'Error', response: 'x', Code: 9 }]);
  ok(!h2.includes('status') && !h2.includes('response') && !h2.includes('Code'), 'undeclared excluded keys still dropped');

  // 5. No template / template without declarations: same behaviour as before
  sheet = null; _getOrderedSheet([row], null); ok(sheet.header === null, 'no template -> plain json_to_sheet');
  ok(!exportHeaders({}, [row]).includes('Status'), 'template without declarations still drops Status');

  // 6. live-meta outputConfig override is honoured at export time
  const tpl = { ...farmer, outputColumns: [], outputConfig: { excelMapping: [{ colName: 'Status' }] } };
  const h3 = exportHeaders(tpl, [row]); ok(h3.includes('Status') && !h3.includes('Response'), 'excelMapping read at export time');

  // 7. Every registry script builds a template whose outputColumns are plain strings
  for (const s of registry) {
    const t = TEMPLATES[s.name.replace('.py', '')];
    ok(t && Array.isArray(t.outputColumns) && t.outputColumns.every(c => typeof c === 'string'), 'outputColumns strings: ' + s.name);
  }

  console.log(`results_export_columns: ${checks} checks passed`);
})().catch(e => { console.log = quiet; console.error(e); process.exit(1); });
