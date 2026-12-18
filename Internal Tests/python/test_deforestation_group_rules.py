"""
Internal regression test (not deployed). Run from project root:
    python "Internal Tests/python/test_deforestation_group_rules.py"

Rules that hold for EVERY tenant variant of the 'Deforestation Data Creation'
group, checked by loading each variant registered in System/scripts_registry.json.
A new tenant added later is checked automatically by this file.

  1. every registered variant file exists and its TENANT matches the registry
  2. the farmer payload ALWAYS carries a non-empty farmerCode - a tenant whose
     sheet has no farmer code column uses the farmer name
  3. the farmer payload always carries a 'data' object - the farmer API answers
     HTTP 500 when that key is missing (verified against QA7 on 2026-12-17)
  4. no variant sends a unit on declaredArea - the asset API ignores it and
     reads the count in the company's area unit
  5. the COMMON FLOW section is byte-identical to the Default variant's
  6. no variant writes a 'Tenant' output column (removed from the UI)
  7. the registry columns of a variant match its script's INPUT_COLUMNS /
     MANDATORY_COLUMNS, and the group's optional steps match the script's
  8. every variant splits its value checks into farmer_problems /
     asset_problems, so a bad asset value cannot stop the farmer being created
  9. in every variant a missing OPTIONAL value leaves the three core steps
     alone and ends the row 'Partial', never 'Fail'
"""
import importlib.util
import io
import json
import os
import sys
import unittest

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPTS = os.path.join(ROOT, 'Converted Scripts')
sys.path[:0] = [ROOT, SCRIPTS]

GROUP = 'Deforestation Data Creation'
DEFAULT_FILE = 'Deforestation_Data_Creation_Default.py'
COMMON_START = '# COMMON FLOW'

with io.open(os.path.join(ROOT, 'System', 'scripts_registry.json'), encoding='utf-8') as fh:
    REGISTRY = json.load(fh)
ENTRY = next(e for e in REGISTRY if e.get('name') == GROUP)
VARIANTS = ENTRY['tenantConfig']['variants']


def load(filename):
    path = os.path.join(SCRIPTS, filename)
    spec = importlib.util.spec_from_file_location('variant_' + filename[:-3], path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def common_section(filename):
    text = io.open(os.path.join(SCRIPTS, filename), encoding='utf-8', newline='').read()
    assert COMMON_START in text, filename + ' has no COMMON FLOW marker'
    return text[text.index(COMMON_START):]


def sample_row(module):
    """A filled row for this variant, whatever its columns are called."""
    row = {}
    for column in module.INPUT_COLUMNS:
        low = column.lower()
        if 'phone' in low:
            row[column] = '91 9876500001'
        elif 'user id' in low or 'project' in low:
            row[column] = '10851'
        elif 'area' in low:
            row[column] = '1'
        elif 'date of sowing' in low:
            row[column] = '2026-01-15'
        elif 'coordinates' in low:
            row[column] = '[[[77.10,12.90],[77.11,12.90],[77.11,12.91],[77.10,12.91],[77.10,12.90]]]'
        else:
            row[column] = 'Sample %s' % column
    return row


class _StubClient(object):
    """Stands in for Client where a variant's builder looks a master value up."""

    def soil_type_id(self, name):
        return 1

    def irrigation_type_id(self, name):
        return 1


class GroupRuleTests(unittest.TestCase):
    def test_at_least_one_variant_and_the_default_is_registered(self):
        self.assertTrue(VARIANTS, 'the group registers no tenant')
        self.assertIn(DEFAULT_FILE, [v['filename'] for v in VARIANTS])
        self.assertEqual(ENTRY['tenantConfig']['default'], 'Default')

    def test_every_variant_file_exists_and_names_its_tenant(self):
        for variant in VARIANTS:
            path = os.path.join(SCRIPTS, variant['filename'])
            self.assertTrue(os.path.exists(path), 'missing script: ' + variant['filename'])
            self.assertEqual(load(variant['filename']).TENANT, variant['tenant'],
                             'TENANT in %s must match the registry' % variant['filename'])

    def test_farmer_payload_always_carries_a_farmer_code(self):
        """Standing rule: the farmer code is always sent. No column for it -> the farmer name."""
        for variant in VARIANTS:
            module = load(variant['filename'])
            row = sample_row(module)
            payload, error = module.build_farmer_payload(None, row)
            self.assertIsNone(error, variant['tenant'])
            self.assertIn('farmerCode', payload,
                          "%s: the farmer payload must carry a farmerCode" % variant['tenant'])
            self.assertTrue(str(payload['farmerCode']).strip(),
                            "%s: farmerCode must not be empty" % variant['tenant'])
            if 'Farmer Code' not in module.INPUT_COLUMNS:
                self.assertEqual(payload['farmerCode'], payload['firstName'],
                                 "%s: with no farmer code column the farmer name is used"
                                 % variant['tenant'])

    def test_farmer_payload_always_carries_a_data_object(self):
        """The farmer API answers HTTP 500 when 'data' is missing from the body,
        even when the tenant has nothing to put in it (verified on QA7)."""
        for variant in VARIANTS:
            module = load(variant['filename'])
            payload, _ = module.build_farmer_payload(None, sample_row(module))
            self.assertIn('data', payload,
                          "%s: the farmer payload must carry 'data' (missing -> HTTP 500)"
                          % variant['tenant'])
            self.assertIsInstance(payload['data'], dict, variant['tenant'])

    def test_every_variant_can_continue_a_farmer_on_the_next_rows(self):
        """A row with ALL farmer columns empty is another asset for the farmer
        above it. Every variant must declare FARMER_COLUMNS (what gets carried
        down), it must contain the farmer key columns, and the registry must
        group rows by that tenant's key column with fill-down on, so a farmer's
        rows are never split across batches."""
        group = ENTRY
        self.assertIs(group.get('groupByFillDown'), True,
                      'the group must ask the page to carry a blank key down')
        for variant in VARIANTS:
            module = load(variant['filename'])
            tenant = variant['tenant']
            self.assertTrue(getattr(module, 'FARMER_COLUMNS', None),
                            '%s: no FARMER_COLUMNS declared' % tenant)
            for key_column in module.FARMER_KEY_COLUMNS:
                self.assertIn(key_column, module.FARMER_COLUMNS, tenant)
            sheet = [c['name'] for c in module.SHEET_COLUMNS]
            for column in module.FARMER_COLUMNS:
                self.assertIn(column, sheet,
                              '%s: FARMER_COLUMNS names a column the sheet does not have' % tenant)
            self.assertEqual(variant.get('groupByColumn'), module.FARMER_KEY_COLUMNS[0],
                             '%s: the registry groups by a different column than the script keys on'
                             % tenant)

    def test_asset_payload_never_sends_a_declared_area_unit(self):
        """The asset API drops any unit on declaredArea (unit, unitName and
        unitSymbol were all verified on QA7) and reads the count in the
        company's area unit, so no variant sends one."""
        for variant in VARIANTS:
            module = load(variant['filename'])
            payload, _ = module.build_asset_payload(_StubClient(), sample_row(module), 1)
            area = payload.get('declaredArea') or {}
            self.assertEqual(sorted(area), ['count'],
                             "%s: declaredArea must carry only 'count'" % variant['tenant'])

    def test_common_flow_is_identical_in_every_variant(self):
        reference = common_section(DEFAULT_FILE)
        for variant in VARIANTS:
            self.assertEqual(common_section(variant['filename']), reference,
                             "%s: the COMMON FLOW section must be byte-identical to %s - "
                             "a tenant only changes its own block above the marker"
                             % (variant['filename'], DEFAULT_FILE))

    def test_no_tenant_output_column(self):
        self.assertNotIn('Tenant', ENTRY['outputColumns'])
        self.assertNotIn('Tenant', [m['colName'] for m in ENTRY['outputConfig']['uiMapping']])
        for variant in VARIANTS:
            module = load(variant['filename'])
            self.assertNotIn('Tenant', module.RESULT_COLUMNS, variant['tenant'])
            self.assertEqual(module.RESULT_COLUMNS, ENTRY['outputColumns'],
                             '%s: result columns must match the registry' % variant['tenant'])

    def test_registry_columns_match_each_script(self):
        for variant in VARIANTS:
            module = load(variant['filename'])
            columns = variant.get('columns') or ENTRY['columns']
            self.assertEqual([c['name'] for c in columns], module.INPUT_COLUMNS,
                             '%s: registry columns' % variant['tenant'])
            self.assertEqual([c['name'] for c in columns if c['type'] == 'Mandatory'],
                             module.MANDATORY_COLUMNS,
                             '%s: registry mandatory columns' % variant['tenant'])

    def test_every_variant_checks_farmer_and_asset_values_separately(self):
        """The split is what lets a row with bad asset data still get its
        farmer. A tenant that puts an asset check in farmer_problems would
        silently throw those rows away."""
        for variant in VARIANTS:
            module = load(variant['filename'])
            tenant = variant['tenant']
            self.assertTrue(callable(getattr(module, 'farmer_problems', None)),
                            '%s: farmer_problems is missing' % tenant)
            self.assertTrue(callable(getattr(module, 'asset_problems', None)),
                            '%s: asset_problems is missing' % tenant)
            self.assertFalse(hasattr(module, 'tenant_problems'),
                             '%s: tenant_problems was replaced by the two above' % tenant)
            # the mandatory columns split cleanly between the two steps
            self.assertEqual(sorted(module.MANDATORY_FARMER_COLUMNS
                                    + module.MANDATORY_ASSET_COLUMNS),
                             sorted(c['name'] for c in module.SHEET_COLUMNS
                                    if c.get('mandatory', True)),
                             '%s: mandatory columns split' % tenant)
            for column in module.MANDATORY_FARMER_COLUMNS:
                self.assertIn(column, module.FARMER_COLUMNS,
                              '%s: %s is checked as a farmer column but is not '
                              'in FARMER_COLUMNS' % (tenant, column))

    def test_a_missing_optional_value_never_fails_a_row(self):
        """Blank Coordinates / Variety / Date of Sowing with their step ticked:
        the row is still created and ends 'Partial', naming what was not done."""
        steps = set(s['key'] for s in ENTRY['optionalSteps'])
        optional_columns = [c for s in ENTRY['optionalSteps'] for c in s['columns']]
        for variant in VARIANTS:
            module = load(variant['filename'])
            tenant = variant['tenant']
            row = sample_row(module)
            for column in optional_columns:
                row[column] = ''
            problems = module.row_problems(row, steps)
            for stage in ('farmer', 'asset', 'validate'):
                self.assertNotIn(stage, problems,
                                 '%s: a blank optional value reached the %s step'
                                 % (tenant, stage))
            for stage in module.OPTIONAL_STAGES:
                self.assertIn(stage['key'], problems,
                              '%s: %s was not reported' % (tenant, stage['key']))
                self.assertFalse(module.stage_supplied(row, stage),
                                 '%s: %s counts as supplied' % (tenant, stage['key']))

    def test_every_variant_reports_the_same_three_verdicts(self):
        for variant in VARIANTS:
            module = load(variant['filename'])
            self.assertEqual(module.STATUS_COLUMNS[-2:], ['Crop Status', 'DOS Status'],
                             '%s: crop and date of sowing report separately'
                             % variant['tenant'])
            self.assertEqual(module.RESULT_COLUMNS[-2:], ['Status', 'Response'])

    def test_optional_steps_match_in_every_variant(self):
        declared = {s['key']: s for s in ENTRY['optionalSteps']}
        for variant in VARIANTS:
            module = load(variant['filename'])
            self.assertEqual(sorted(s['key'] for s in module.OPTIONAL_STEPS), sorted(declared))
            columns = [c['name'] for c in (variant.get('columns') or ENTRY['columns'])]
            for step in module.OPTIONAL_STEPS:
                self.assertEqual(declared[step['key']]['columns'], step['columns'],
                                 '%s: %s columns' % (variant['tenant'], step['key']))
                self.assertEqual(declared[step['key']]['statusColumns'], step['statuses'],
                                 '%s: %s status columns' % (variant['tenant'], step['key']))
                for column in step['columns']:
                    self.assertIn(column, columns,
                                  '%s: %s is not in this tenant\'s columns'
                                  % (variant['tenant'], column))


if __name__ == '__main__':
    unittest.main(verbosity=2)
