// Internal regression test (not deployed). Run from project root:
//   node "Internal Tests/js/group_by_fill_down.test.js"
// BATCHING for the Deforestation group: a sheet row whose farmer columns are
// empty is another asset for the farmer of the row ABOVE it. The script carries
// those values down, but it can only do that if the page keeps a farmer's rows
// in ONE batch - so the grouping key must be carried down too ("groupByFillDown").
// Checks the real batching code sliced out of script.js, and the registry.
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'System', 'scripts_registry.json'), 'utf8'));
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };

// --- the real grouping + batching, lifted out of the execute handler --------
const start = src.indexOf('let executionUnits = [];');
const end = src.indexOf('console.log(`[Execute] Prepared ${batches.length} Batches');
assert.ok(start > 0 && end > start, 'could not find the batching block in script.js');
const batchingSrc = src.slice(start, end);

function batchRows(rows, template, batchSize) {
  const fn = new Function('rowsToProcess', 'template', 'batchSize', 'console',
    batchingSrc + '\nreturn batches;');
  return fn(rows, template, batchSize, { log() {} });
}

const row = (farmer, asset) => ({ 'Farmer Name': farmer, 'Asset Name': asset });

// The user's sheet: one farmer row, then rows with the farmer columns blank.
const sheet = [
  row('Adriana Gutierrez Carrillo', '26111029393'),
  row('Adriana Lopez Munoz', '26111031608'),
  row('', '26111031608-1'),
  row('Agri. El Centavo', '26150390027'),
  row('', '26150390027-1'),
  row('', '26150390027-2'),
  row('', '26150390027-3'),
];

// --- 1. with fill-down: a farmer's rows stay together ------------------------
let batches = batchRows(sheet, { groupByColumn: 'Farmer Name', groupByFillDown: true }, 5);
const batchOf = (assetName) => batches.findIndex(b => b.some(r => r['Asset Name'] === assetName));
ok(batchOf('26111031608') === batchOf('26111031608-1'),
  "a blank-farmer row is batched with the row above it");
ok(batchOf('26150390027') === batchOf('26150390027-1')
  && batchOf('26150390027') === batchOf('26150390027-2')
  && batchOf('26150390027') === batchOf('26150390027-3'),
  'all four rows of one farmer land in the same batch');
ok(batches.reduce((n, b) => n + b.length, 0) === sheet.length, 'no row is lost or duplicated');
const inBatch = batches[batchOf('26150390027')].map(r => r['Asset Name']);
ok(inBatch.indexOf('26150390027') < inBatch.indexOf('26150390027-1'),
  'the farmer row comes before the rows that continue it');

// a group larger than the batch size still stands together
batches = batchRows(sheet, { groupByColumn: 'Farmer Name', groupByFillDown: true }, 2);
ok(batchOf('26150390027') === batchOf('26150390027-3'),
  'a farmer with more rows than the batch size is not split');

// --- 2. without the flag, nothing changes for existing scripts ---------------
batches = batchRows(sheet, { groupByColumn: 'Farmer Name' }, 5);
const blankGroup = batches.find(b => b.some(r => r['Asset Name'] === '26111031608-1'));
ok(!blankGroup.some(r => r['Asset Name'] === '26111031608'),
  'without groupByFillDown the old behaviour is kept exactly (blanks group as UNK)');

// no grouping at all: one row per unit, batched in order
batches = batchRows(sheet, {}, 3);
ok(batches.length === 3 && batches[0].length === 3 && batches[2].length === 1,
  'a script with no groupByColumn batches row by row as before');

// --- 3. the registry asks for it, per tenant --------------------------------
const entry = registry.find(s => s.name === 'Deforestation Data Creation');
ok(!!entry, 'the Deforestation group is registered');
ok(entry.groupByFillDown === true, 'the group turns fill-down on');
const variants = entry.tenantConfig.variants;
ok(variants.find(v => v.tenant === 'batmx').groupByColumn === 'Farmer Name',
  'batmx groups by Farmer Name (it has no farmer code)');
ok(variants.find(v => v.tenant === 'Default').groupByColumn === 'Farmer Code',
  'Default groups by Farmer Code');
const others = registry.filter(s => s.name !== 'Deforestation Data Creation');
ok(others.every(s => s.groupByFillDown === undefined),
  'no other script opts in, so none of them change');

// --- 4. a tenant's own grouping column reaches the template -----------------
ok(/template\.groupByColumn = variant\.groupByColumn \|\| template\.__allGroupByColumn/.test(src),
  'picking a tenant switches the grouping column');
ok(/groupByFillDown: script\.groupByFillDown/.test(src),
  'the registry key is carried onto the template');

console.log(`group_by_fill_down: ${checks} checks passed`);
