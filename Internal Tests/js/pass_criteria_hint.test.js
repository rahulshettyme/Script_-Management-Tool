// Internal regression test (not deployed). Run from project root: node "Internal Tests/js/pass_criteria_hint.test.js"
// Onboarding Pass Criteria column helper (script_management_v2.js): suggests mapped output columns and warns when
// the typed column is not one of them. Warn-only: the saved value and pass/fail evaluation must not change.
// Regression for "PR Batch Enable": column typed as 'plotRisk.Status' silently fell back to default PASS/SUCCESS/TRUE.
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script_management_v2.js'), 'utf8');
const slice = (a, b) => { const s = src.indexOf(a); assert.ok(s >= 0, 'missing ' + a); const e = src.indexOf(b, s); assert.ok(e > s, 'missing ' + b); return src.slice(s, e); };

// --- stub DOM ---
const el = (props = {}) => Object.assign({ value: '', innerHTML: '', textContent: '', style: {}, classList: { contains: () => false } }, props);
const nodes = { passCriteriaCol: el({ id: 'passCriteriaCol' }), passCriteriaColOptions: el(), passCriteriaColWarn: el({ style: { display: 'none' } }) };
let mapped = [];
const listeners = {};
global.document = {
  getElementById: id => nodes[id] || null,
  querySelectorAll: () => mapped.map(v => ({ value: v })),
  addEventListener: (type, fn) => { listeners[type] = fn; },
};
eval(slice('function getMappedOutputColumnNames', 'function getOutputConfigFromUI') +
  '\nglobal.refreshPassCriteriaColHint = refreshPassCriteriaColHint; global.getMappedOutputColumnNames = getMappedOutputColumnNames;');

let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; };
const warn = nodes.passCriteriaColWarn;

// 1. Suggestions = unique UI + Excel column names
mapped = ['CA Name', 'CA ID', 'Status', 'Status', 'API response', ' srPlotId '];
assert.deepStrictEqual(getMappedOutputColumnNames(), ['CA Name', 'CA ID', 'Status', 'API response', 'srPlotId']); checks++;

// 2. Wrong column -> warning shown, value NOT rewritten
nodes.passCriteriaCol.value = 'plotRisk.Status';
refreshPassCriteriaColHint();
ok(warn.style.display === 'block' && warn.textContent.includes("'plotRisk.Status'"), 'warning shown for unmapped column');
ok(nodes.passCriteriaCol.value === 'plotRisk.Status', 'saved value untouched');
ok(nodes.passCriteriaColOptions.innerHTML.includes('value="Status"'), 'datalist populated');

// 3. Correct / empty column -> no warning
nodes.passCriteriaCol.value = 'Status'; refreshPassCriteriaColHint();
ok(warn.style.display === 'none', 'no warning for mapped column');
nodes.passCriteriaCol.value = ''; refreshPassCriteriaColHint();
ok(warn.style.display === 'none', 'no warning when empty');

// 4. No mapping defined (legacy config) -> never warns
mapped = []; nodes.passCriteriaCol.value = 'Anything'; refreshPassCriteriaColHint();
ok(warn.style.display === 'none', 'no warning without mapping');

// 5. Events wired via delegation (element may not exist when the script loads)
ok(typeof listeners.focusin === 'function' && typeof listeners.input === 'function', 'delegated listeners registered');
mapped = ['Status']; nodes.passCriteriaCol.value = 'Bad';
listeners.input({ target: nodes.passCriteriaCol });
ok(warn.style.display === 'block', 'input event refreshes hint');

// 6. Evaluation logic untouched: exact-key match still used by onboarding preview
const evalSrc = slice('function evaluateOnboardingRowStatus', '// 2. Default Criteria');
ok(evalSrc.includes('row[passCriteria.column] !== undefined'), 'onboarding evaluation unchanged');

console.log(`pass_criteria_hint: ${checks} checks passed`);
