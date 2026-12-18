// Internal regression test (not deployed). Run from project root:
//   node "Internal Tests/js/partial_status.test.js"
// 'Partial' is a THIRD outcome for a result row: the row was created, but a
// step it asked for did not run because a value was missing. It must not be
// counted or coloured as a failure - and no existing script may be affected,
// because none of them ever returns 'Partial'.
// Checks the real evaluateRowStatus sliced out of script.js, the progress
// badge, and the Deforestation registry entry.
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'createbulkdata.html'), 'utf8');
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'System', 'scripts_registry.json'), 'utf8'));
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };

// --- the real status evaluation, lifted out of script.js --------------------
const start = src.indexOf('function evaluateRowStatus(row, template) {');
assert.ok(start > 0, 'could not find evaluateRowStatus in script.js');
const end = src.indexOf('\n}', src.indexOf('return { isPass, isFail, isPartial,', start)) + 2;
const evaluateRowStatus = new Function('return ' + src.slice(start, end))();

// --- 1. the three outcomes --------------------------------------------------
const pass = evaluateRowStatus({ Status: 'Pass' }, {});
ok(pass.isPass && !pass.isFail && !pass.isPartial, "'Pass' is a pass");

const fail = evaluateRowStatus({ Status: 'Fail' }, {});
ok(!fail.isPass && fail.isFail && !fail.isPartial, "'Fail' is a fail");

const partial = evaluateRowStatus({ Status: 'Partial' }, {});
ok(!partial.isPass, "'Partial' is not a pass");
ok(partial.isPartial, "'Partial' is reported as partial");
ok(!partial.isFail, "'Partial' is NOT counted as a failure");

ok(evaluateRowStatus({ Status: 'partial' }, {}).isPartial, 'case does not matter');

// --- 2. nothing else changed ------------------------------------------------
[['Success', 'isPass'], ['passed', 'isPass'], ['true', 'isPass'],
 ['Error', 'isFail'], ['Failed to create', 'isFail'], ['Something else', 'isFail']]
  .forEach(([value, flag]) => {
    ok(evaluateRowStatus({ Status: value }, {})[flag] === true,
      `'${value}' still reports ${flag}`);
  });
ok(evaluateRowStatus({ Status: 'Unknown' }, {}).isFail === false,
  "'Unknown' is still neither pass nor fail");
ok(evaluateRowStatus({ Status: '' }, {}).isFail === false,
  'an empty status is still neither pass nor fail');

// a script with its own pass criteria is untouched
const template = { outputConfig: { passCriteria: { column: 'Result', values: ['Done'] } } };
ok(evaluateRowStatus({ Result: 'Done' }, template).isPass, 'custom pass criteria still pass');
ok(evaluateRowStatus({ Result: 'Nope' }, template).isFail, 'custom pass criteria still fail');

// --- 3. the counters and the badge -----------------------------------------
ok(/let partial = 0;/.test(src), 'the execute handler counts partial rows');
ok(/chunkFail = chunkResults\.length - chunkPass - chunkPartial/.test(src),
  'partial rows are taken out of the fail count');
ok((src.match(/updateProgress\(processed, total, pass, fail, partial\)/g) || []).length === 2,
  'both the parallel and the sequential loop report the partial count');
ok(/function updateProgress\(current, total, passCount, failCount, partialCount = 0\)/.test(src),
  'updateProgress takes the partial count, defaulting to 0 for every other script');
ok(/partialStat.*classList\.toggle\('hidden', !partialCount\)/.test(src),
  'the badge is hidden unless a script reports partial rows');
ok(/id="partial-stat"/.test(html) && /id="partial-count"/.test(html),
  'the page has the partial badge');
ok(/class="stat-item partial hidden"/.test(html), 'the badge starts hidden');
ok(/\.status-partial \{/.test(html), 'partial has its own colour');
ok(/statusEval\.isPartial\) \{\r?\n\s+td\.classList\.add\('status-partial'\)/.test(src),
  'the Status cell uses that colour');

// the audit record still accounts for every row
ok(/const failCount = parseInt\(elements\.failCount\?\.textContent \|\| '0', 10\) \+ partialCount;/.test(src),
  'the audit record keeps pass + fail = every row');

// --- 4. the script that produces it ----------------------------------------
const entry = registry.find(e => e.name === 'Deforestation Data Creation');
ok(entry, 'the Deforestation group is registered');
ok(entry.outputColumns.includes('Crop Status') && entry.outputColumns.includes('DOS Status'),
  'crop and date of sowing report separately');
ok(!entry.outputColumns.includes('Crop/DOS Status'), 'the joined column is gone');
ok(entry.outputConfig.uiMapping.some(m => m.colName === 'Crop Status')
  && entry.outputConfig.uiMapping.some(m => m.colName === 'DOS Status'),
  'both show in the results table');
ok(/Partial/.test(entry.description), 'the registry tells the user about Partial rows');

// no OTHER registered script claims to return 'Partial'
const others = registry.filter(e => e.name !== 'Deforestation Data Creation');
ok(others.every(e => !(e.outputColumns || []).includes('Partial')),
  'no legacy script is affected');

console.log(`partial_status: ${checks} checks passed`);
