// Internal regression test (not deployed). Run from project root: node "Internal Tests/js/tenant_script_groups.test.js"
// Script GROUPS on the bulk data page: a registry entry with "tenantConfig" offers a Tenant dropdown
// and runs the picked tenant's own script file, and one with "optionalSteps" offers tick boxes that
// are never ticked by default and that add/remove their columns. Every other script must be untouched.
// Loads the real loadCustomScripts + the real tenant-group block out of script.js (stubbed DOM,
// real System/scripts_registry.json). No network, no browser.
const fs = require('fs'); const assert = require('assert'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
const slice = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker); assert.ok(s >= 0, 'missing ' + startMarker);
  const e = src.indexOf(endMarker, s); assert.ok(e > s, 'missing end ' + endMarker);
  return src.slice(s, e);
};
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'System', 'scripts_registry.json'), 'utf8'));

// --- DOM-lite stubs ---------------------------------------------------------
class FakeClassList {
  constructor() { this.set = new Set(['hidden']); }
  add(c) { this.set.add(c); }
  remove(c) { this.set.delete(c); }
  contains(c) { return this.set.has(c); }
}
class FakeNode {
  constructor(tag) { this.tag = tag || 'div'; this.classList = new FakeClassList(); this.children = []; this._html = ''; this.textContent = ''; this.value = ''; this.checked = false; this.style = {}; this.listeners = {}; }
  set innerHTML(v) { this._html = v; if (v === '') this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(child) { this.children.push(child); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { (this.listeners[type] || []).forEach(fn => fn(event)); }
  options() { return this.children.map(c => c.value); }
}
global.document = { createElement: (tag) => new FakeNode(tag) };

const tenantGroup = new FakeNode();
const tenantSelect = new FakeNode();
const tenantLabel = new FakeNode();
const tenantHint = new FakeNode();
const templateInfo = new FakeNode();
const templateColumns = new FakeNode();
const stepsGroup = new FakeNode();
const stepsList = new FakeNode();
global.elements = {
  tenantVariantGroup: tenantGroup,
  tenantVariantSelect: tenantSelect,
  tenantVariantLabel: tenantLabel,
  tenantVariantHint: tenantHint,
  optionalStepsGroup: stepsGroup,
  optionalStepsList: stepsList,
  templateInfo,
  templateColumns
};
global.TEMPLATES = {}; global.TEAM_SCRIPTS = { qa_team: [], cs_team: [] };
global.selectedDataType = null;
global.fetch = async () => ({ json: async () => registry });

const quiet = console.log; console.log = () => {};
eval(slice('async function loadCustomScripts', '// Call on load') + '\nglobal.loadCustomScripts = loadCustomScripts;');
eval(slice('// SCRIPT GROUPS: TENANTS AND OPTIONAL STEPS', 'async function handleScriptSelection') +
  '\nglobal.setupTenantVariants = setupTenantVariants;' +
  '\nglobal.hideTenantVariants = hideTenantVariants;' +
  '\nglobal.tenantScriptFilename = tenantScriptFilename;' +
  '\nglobal.getTenantVariants = getTenantVariants;');

let checks = 0; const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const GROUP = 'Deforestation Data Creation';

(async () => {
  await loadCustomScripts();
  console.log = quiet;

  // --- 1. the group is registered, for BOTH teams, with its tenant list -----
  const entry = registry.find(e => e.name === GROUP);
  ok(entry, 'registry has ' + GROUP);
  ok(entry.team === 'Both', 'registered for both QA and CS teams');
  ok(TEAM_SCRIPTS.qa_team.includes(GROUP) && TEAM_SCRIPTS.cs_team.includes(GROUP),
    'listed in both team dropdowns');
  ok(entry.tenantConfig && Array.isArray(entry.tenantConfig.variants) && entry.tenantConfig.variants.length >= 1,
    'tenantConfig.variants present');
  ok(entry.tenantConfig.default === 'Default', "default tenant is 'Default'");
  entry.tenantConfig.variants.forEach(v => {
    ok(fs.existsSync(path.join(ROOT, 'Converted Scripts', v.filename)),
      `tenant ${v.tenant} script exists: ${v.filename}`);
  });

  const template = TEMPLATES[GROUP];
  ok(template, 'template loaded for the group');
  ok(template.tenantConfig, 'tenantConfig reaches the template (loadCustomScripts)');

  // --- 2. selecting the group shows the Tenant dropdown, defaulted ----------
  global.selectedDataType = GROUP;
  setupTenantVariants(template);
  ok(!tenantGroup.classList.contains('hidden'), 'tenant dropdown visible for the group');
  ok(tenantLabel.textContent === 'Tenant *', 'label from tenantConfig.label');
  assert.deepStrictEqual(tenantSelect.options(), entry.tenantConfig.variants.map(v => v.tenant)); checks++;
  ok(tenantSelect.value === 'Default', 'default tenant selected automatically');
  ok(tenantScriptFilename() === 'Deforestation_Data_Creation_Default.py',
    'execute uses the Default tenant file');

  // --- 2b. optional steps: never ticked by default, columns follow ---------
  const stepEntry = entry.optionalSteps;
  ok(Array.isArray(stepEntry) && stepEntry.length === 2, 'registry declares the two optional steps');
  const stepColumns = stepEntry.reduce((all, s) => all.concat(s.columns), []);
  ok(stepColumns.includes('Coordinates') && stepColumns.includes('Variety ID') &&
     stepColumns.includes('Date of Sowing (YYYY-MM-DD)'), 'optional step columns declared');

  setupOptionalSteps(template);
  setupTenantVariants(template);                      // same order as handleScriptSelection
  ok(!stepsGroup.classList.contains('hidden'), 'optional steps shown for the group');
  ok(stepsList.children.length === 2, 'one tick box per optional step');
  const boxes = {};
  stepsList.children.forEach((row, i) => { boxes[stepEntry[i].key] = row.children[0]; });
  ok(Object.keys(boxes).length === 2 && Object.values(boxes).every(b => b.checked === false),
    'no step is ticked by default');
  assert.deepStrictEqual(optionalStepsForRun(template), []); checks++;

  const headers = () => template.columns.map(c => c.header);
  stepColumns.forEach(c => ok(!headers().includes(c), `template leaves out ${c} while unticked`));
  ok(headers().length === entry.columns.length - stepColumns.length, 'only the step columns are dropped');

  // tick Area Audit -> its column comes back, the other step's stays out
  boxes.areaAudit.checked = true; boxes.areaAudit.fire('change');
  assert.deepStrictEqual(optionalStepsForRun(template), ['areaAudit']); checks++;
  ok(headers().includes('Coordinates'), 'Coordinates added to the template when ticked');
  ok(!headers().includes('Variety ID'), 'Crop/DOS columns still out');
  ok(template.columns.find(c => c.header === 'Coordinates').required === true,
    'a ticked step column is mandatory again');

  // tick Crop/DOS too -> the full column set
  boxes.cropDos.checked = true; boxes.cropDos.fire('change');
  assert.deepStrictEqual(optionalStepsForRun(template).sort(), ['areaAudit', 'cropDos']); checks++;
  assert.deepStrictEqual(headers(), entry.columns.map(c => c.name)); checks++;

  // untick both -> back to the short template, nothing lost permanently
  boxes.areaAudit.checked = false; boxes.areaAudit.fire('change');
  boxes.cropDos.checked = false; boxes.cropDos.fire('change');
  assert.deepStrictEqual(optionalStepsForRun(template), []); checks++;
  stepColumns.forEach(c => ok(!headers().includes(c), `${c} dropped again`));

  // re-selecting the script starts unticked again
  boxes.areaAudit.checked = true; boxes.areaAudit.fire('change');
  setupOptionalSteps(template);
  ok(stepsList.children.length === 2 && stepsList.children.every(r => r.children[0].checked === false),
    'tick boxes rebuilt unticked on re-selection');
  assert.deepStrictEqual(optionalStepsForRun(template), []); checks++;
  setupTenantVariants(template);

  // --- 3. the second tenant switches the file AND its own columns ----------
  const batmx = entry.tenantConfig.variants.find(v => v.tenant === 'batmx');
  ok(batmx && Array.isArray(batmx.columns) && batmx.columns.length > 0,
    'batmx declares its own columns');
  const groupColumns = template.columns.map(c => c.header);
  ok(tenantSelect.options().join(',') === 'Default,batmx', 'both tenants listed');
  ok(tenantScriptFilename() === 'Deforestation_Data_Creation_Default.py', 'defaults to Default');

  tenantSelect.value = 'batmx';
  tenantSelect.fire('change', { target: { value: 'batmx' } });
  ok(tenantScriptFilename() === 'Deforestation_Data_Creation_batmx.py',
    'picking a tenant switches the script file');
  const batmxExpected = batmx.columns.map(c => c.name).filter(c => !stepColumns.includes(c));
  assert.deepStrictEqual(template.columns.map(c => c.header), batmxExpected); checks++;
  ok(template.columns.find(c => c.header === 'Farmer District').required === false,
    'a non-mandatory tenant column is not required in the template');
  ok(!template.columns.find(c => c.header === 'Declared Unit'),
    "batmx has no Declared Unit column (the API ignores a declared area unit)");
  ok(!template.columns.find(c => c.header === 'Farmer Code'),
    'Default-only columns are gone for batmx');

  // the optional steps still filter the tenant's own columns
  boxes.areaAudit.checked = true; boxes.areaAudit.fire('change');
  ok(template.columns.map(c => c.header).includes('Coordinates'),
    'ticking a step adds its column to the tenant template too');
  boxes.areaAudit.checked = false; boxes.areaAudit.fire('change');

  tenantSelect.fire('change', { target: { value: 'Default' } });
  assert.deepStrictEqual(template.columns.map(c => c.header), groupColumns); checks++;
  ok(tenantScriptFilename() === 'Deforestation_Data_Creation_Default.py',
    'switching back restores the group file and columns');

  // --- 4. every other script is untouched ----------------------------------
  const plain = TEMPLATES['Add Farmer'];
  ok(plain && !plain.tenantConfig, 'a normal script has no tenantConfig');
  ok(getTenantVariants(plain) === null, 'no variants for a normal script');
  global.selectedDataType = 'Add Farmer';
  setupTenantVariants(plain);
  ok(tenantGroup.classList.contains('hidden'), 'tenant dropdown hidden for a normal script');
  ok(tenantScriptFilename() === null, 'execute falls back to the registry filename');
  setupOptionalSteps(plain);
  ok(getOptionalSteps(plain) === null, 'a normal script declares no optional steps');
  ok(stepsGroup.classList.contains('hidden'), 'optional steps hidden for a normal script');
  ok(optionalStepsForRun(plain) === null, 'no optionalSteps key is sent for a normal script');
  assert.deepStrictEqual(plain.columns.map(c => c.header), plain.__allColumns.map(c => c.header)); checks++;
  ok(tenantSelect.options().length === 0, 'tenant options cleared');

  // changing the (stale) dropdown must not touch a normal script
  tenantSelect.fire('change', { target: { value: 'Acme' } });
  ok(tenantScriptFilename() === null, 'a change event cannot repoint a normal script');

  // --- 5. team change hides it again ---------------------------------------
  global.selectedDataType = GROUP;
  setupTenantVariants(TEMPLATES[GROUP]);
  hideTenantVariants();
  hideOptionalSteps();
  ok(tenantGroup.classList.contains('hidden'), 'hidden on team change / reset');
  ok(stepsGroup.classList.contains('hidden'), 'steps hidden on team change / reset');
  ok(tenantScriptFilename() === null, 'no tenant file after reset');

  // --- 6. the group only uses files that exist and are uniquely registered --
  const filenames = registry.map(e => e.filename);
  entry.tenantConfig.variants.forEach(v => {
    const registeredElsewhere = registry.filter(e => e.filename === v.filename && e.name !== GROUP);
    ok(registeredElsewhere.length === 0, `${v.filename} is not registered as a separate script`);
  });
  ok(filenames.filter(f => f === entry.filename).length === 1, 'group filename registered once');

  console.log(`tenant_script_groups: ${checks} checks passed`);
})().catch(e => { console.log = quiet; console.error(e); process.exit(1); });
