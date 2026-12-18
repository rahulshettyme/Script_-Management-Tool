"""
Internal regression test (not deployed). Run from project root:
    python "Internal Tests/python/test_deforestation_batmx.py"

The tenant variant 'batmx' of Deforestation Data Creation
(Converted Scripts/Deforestation_Data_Creation_batmx.py), with its HTTP session
stubbed in-process (no network). Checks this tenant's own farmer and asset
payloads (keys, address mapping, declared area), that a blank NON-MANDATORY
column is sent empty instead of failing the row, that a blank mandatory one
still fails the row before any API call, the farmer key (name, not code), and
that the COMMON FLOW section is byte-identical to the Default variant's.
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
sys.path[:0] = [ROOT, SCRIPTS, os.path.join(ROOT, 'Internal Tests', 'python')]

# the stubbed session + canned API answers live with the Default variant's test
from test_deforestation_data_creation import FakeSession  # noqa: E402

SCRIPT = os.path.join(SCRIPTS, 'Deforestation_Data_Creation_batmx.py')
DEFAULT_SCRIPT = os.path.join(SCRIPTS, 'Deforestation_Data_Creation_Default.py')

_spec = importlib.util.spec_from_file_location('deforestation_batmx', SCRIPT)
mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mod)

BASE = 'https://api.test.local'
COMMON_MARKER = ('# ===========================================================================\n'
                 '# COMMON FLOW  -  identical in every tenant variant (do not edit per tenant)\n')


def batmx_row(**overrides):
    row = {
        'Farmer Name': 'BAT Farmer 1',
        'AssignedTo User ID': '10851',
        'Farmer Address': '# 135-B, Mariyana Doddi, Hanakere, Mandya, Karnataka, 571404',
        'Farmer Country': 'India',
        'Farmer District': 'Mandya',
        'Farmer Village': 'Hanakere',
        'Asset Name': 'BAT Asset 1',
        'Declared Area': '1.5',
        'Asset Address': 'Hanakere, Mandya, Karnataka',
        'Asset Country': 'India',
        'Asset District': 'Mandya',
        'Asset Village': 'Hanakere',
        'Project ID': '3370902',
    }
    row.update(overrides)
    return row


class BatmxTenantTests(unittest.TestCase):
    def setUp(self):
        self.session = FakeSession()
        self.client = mod.Client(BASE, 'tok')
        self.client.session = self.session

    def run_rows(self, rows, steps=()):
        return mod.run_flow(self.client, [dict(r) for r in rows], 1, set(steps))

    # -- 1. this tenant's payloads ---------------------------------------
    def test_farmer_payload_keys(self):
        out = self.run_rows([batmx_row()])[0]
        self.assertEqual(out['Farmer Status'], 'Pass', out.get('Response'))
        self.assertNotIn('Tenant', out)          # not an output column

        farmer = self.session.body('POST', '/api/farmers')
        self.assertEqual(sorted(farmer), ['address', 'assignedTo', 'data', 'farmerCode', 'firstName'])
        self.assertEqual(farmer['firstName'], 'BAT Farmer 1')
        # rule for every variant: the farmer code is always sent; this tenant has
        # no column for it, so the farmer name is used
        self.assertEqual(farmer['farmerCode'], 'BAT Farmer 1')
        self.assertEqual(farmer['assignedTo'], [{'id': 10851}])   # id only, no name
        self.assertEqual(farmer['address'], {
            'formattedAddress': '# 135-B, Mariyana Doddi, Hanakere, Mandya, Karnataka, 571404',
            'country': 'India',
            'administrativeAreaLevel2': 'Mandya',   # district
            'sublocalityLevel2': 'Hanakere',                 # village
        })

    def test_asset_payload_keys(self):
        self.run_rows([batmx_row()])
        asset = self.session.body('POST', '/api/assets')
        self.assertEqual(sorted(asset), ['address', 'declaredArea', 'name', 'ownerId'])
        self.assertEqual(asset['name'], 'BAT Asset 1')
        self.assertEqual(asset['ownerId'], 7002)          # 'belongs to' = the farmer just created
        # no unit: the asset API ignores one and reads the count in the
        # company's area unit
        self.assertEqual(asset['declaredArea'], {'count': 1.5})
        self.assertEqual(asset['address'], {
            'formattedAddress': 'Hanakere, Mandya, Karnataka',
            'country': 'India',
            'administrativeAreaLevel2': 'Mandya',
            'sublocalityLevel2': 'Hanakere',
        })

    def test_no_default_tenant_attributes_are_sent(self):
        self.run_rows([batmx_row()])
        farmer = self.session.body('POST', '/api/farmers')
        asset = self.session.body('POST', '/api/assets')
        # 'data' is present but empty: this tenant sends no phone number, and the
        # farmer API answers HTTP 500 when the key is missing altogether
        self.assertEqual(farmer['data'], {})
        for key in ('soilType', 'irrigationType', 'data'):
            self.assertNotIn(key, asset)
        # and no master-data lookups are needed
        self.assertEqual(self.session.count('GET', '/soil-types'), 0)
        self.assertEqual(self.session.count('GET', '/irrigation-types'), 0)

    # -- 2. non-mandatory columns ----------------------------------------
    def test_blank_non_mandatory_columns_are_sent_empty(self):
        row = batmx_row(**{'Farmer District': '', 'Farmer Village': '',
                           'Asset District': '', 'Asset Village': ''})
        out = self.run_rows([row])[0]
        self.assertEqual(out['Status'], 'Pass', out.get('Response'))   # row NOT skipped
        farmer = self.session.body('POST', '/api/farmers')
        asset = self.session.body('POST', '/api/assets')
        self.assertIsNone(farmer['address']['administrativeAreaLevel2'])
        self.assertIsNone(farmer['address']['sublocalityLevel2'])
        self.assertIsNone(asset['address']['administrativeAreaLevel2'])
        self.assertIsNone(asset['address']['sublocalityLevel2'])
        # the attributes are present, just empty
        self.assertIn('administrativeAreaLevel2', farmer['address'])
        self.assertIn('sublocalityLevel2', asset['address'])

    def test_missing_non_mandatory_columns_entirely(self):
        """A sheet that simply has no District/Village columns still runs."""
        row = batmx_row()
        for column in ['Farmer District', 'Farmer Village', 'Asset District', 'Asset Village']:
            del row[column]
        out = self.run_rows([row])[0]
        self.assertEqual(out['Status'], 'Pass', out.get('Response'))
        self.assertIsNone(self.session.body('POST', '/api/farmers')['address']['sublocalityLevel2'])

    def test_only_the_formatted_address_is_mandatory(self):
        """Of the address columns only the formatted address must be filled;
        country, district and village may all be blank and are sent empty."""
        row = batmx_row(**{'Farmer Country': '', 'Asset Country': '',
                           'Farmer District': '', 'Farmer Village': '',
                           'Asset District': '', 'Asset Village': ''})
        out = self.run_rows([row])[0]
        self.assertEqual(out['Status'], 'Pass', out.get('Response'))
        self.assertEqual(self.session.body('POST', '/api/farmers')['address']['country'], '')
        self.assertEqual(self.session.body('POST', '/api/assets')['address']['country'], '')

    def test_missing_formatted_address_fails_only_its_own_step(self):
        row = batmx_row(**{'Asset Address': ''})
        out = self.run_rows([row])[0]
        self.assertEqual(out['Farmer Status'], 'Pass')      # the farmer is still created
        self.assertEqual(out['Asset Status'], 'Fail')
        self.assertEqual(self.session.count('POST', '/api/assets'), 0)
        self.assertEqual(out['Status'], 'Fail')
        self.assertIn('Asset Address is missing', out['Response'])

    def test_missing_farmer_address_stops_the_whole_row(self):
        out = self.run_rows([batmx_row(**{'Farmer Address': ''})])[0]
        self.assertEqual(self.session.calls, [])
        self.assertEqual(out['Farmer Status'], 'Fail')
        self.assertEqual(out['Status'], 'Fail')
        self.assertIn('Farmer Address is missing', out['Response'])

    def test_mandatory_and_optional_columns(self):
        self.assertEqual(
            [c['name'] for c in mod.SHEET_COLUMNS if not c['mandatory']],
            ['Farmer Country', 'Farmer District', 'Farmer Village',
             'Asset Country', 'Asset District', 'Asset Village'])
        for column in ['Farmer Country', 'Farmer District', 'Farmer Village',
                       'Asset Country', 'Asset District', 'Asset Village']:
            self.assertNotIn(column, mod.MANDATORY_COLUMNS)
        for column in ['Farmer Name', 'AssignedTo User ID', 'Farmer Address',
                       'Asset Name', 'Declared Area', 'Asset Address', 'Project ID']:
            self.assertIn(column, mod.MANDATORY_COLUMNS)

    # -- 3. the farmer key -----------------------------------------------
    def test_rows_with_the_same_farmer_name_share_one_farmer(self):
        rows = [batmx_row(), batmx_row(**{'Asset Name': 'BAT Asset 2'})]
        out = self.run_rows(rows)
        self.assertEqual(mod.FARMER_KEY_COLUMNS, ['Farmer Name'])
        self.assertEqual(self.session.count('POST', '/api/farmers'), 1)
        self.assertEqual(out[0]['Farmer ID'], out[1]['Farmer ID'])
        self.assertEqual(self.session.count('POST', '/api/assets'), 2)

    def test_a_row_with_empty_farmer_columns_belongs_to_the_row_above(self):
        """The sheet carries asset details only; blank farmer columns mean
        'same farmer as the row above', so the farmer is created once and its
        id is reused."""
        parent = batmx_row(**{'Farmer Name': 'BAT Farmer 9', 'Asset Name': 'BAT Asset 9'})
        child = dict((c, '') for c in mod.FARMER_COLUMNS)
        child.update({'Asset Name': 'BAT Asset 9-1', 'Declared Area': '2',
                      'Asset Address': 'Hanakere', 'Asset Country': 'India',
                      'Asset District': 'Mandya', 'Asset Village': 'Hanakere',
                      'Project ID': '3370902'})
        out = self.run_rows([parent, child])

        self.assertEqual(self.session.count('POST', '/api/farmers'), 1,
                         'the farmer must be created once, not once per asset')
        self.assertEqual(self.session.count('POST', '/api/assets'), 2)
        self.assertEqual(out[0]['Status'], 'Pass', out[0].get('Response'))
        self.assertEqual(out[1]['Status'], 'Pass', out[1].get('Response'))
        self.assertEqual(out[1]['Farmer ID'], out[0]['Farmer ID'])
        self.assertEqual(out[1]['Farmer Name'], 'BAT Farmer 9')   # carried down

    def test_several_assets_can_follow_one_farmer(self):
        parent = batmx_row(**{'Farmer Name': 'BAT Farmer 10'})
        def child(name):
            row = dict((c, '') for c in mod.FARMER_COLUMNS)
            row.update({'Asset Name': name, 'Declared Area': '1',
                        'Asset Address': 'A', 'Asset Country': 'India',
                        'Asset District': '', 'Asset Village': '', 'Project ID': '3370902'})
            return row
        out = self.run_rows([parent, child('A-1'), child('A-2'), child('A-3')])
        self.assertEqual(self.session.count('POST', '/api/farmers'), 1)
        self.assertEqual(self.session.count('POST', '/api/assets'), 4)
        self.assertEqual(len(set(r['Farmer ID'] for r in out)), 1)

    def test_a_partly_filled_farmer_block_is_not_a_continuation(self):
        """Only a WHOLLY empty farmer block means 'same as above'. A row that
        fills some farmer columns is an ordinary row, so a missing mandatory
        column is still reported."""
        parent = batmx_row()
        half = batmx_row(**{'Farmer Name': 'BAT Farmer 11', 'Farmer Address': '',
                            'Asset Name': 'BAT Asset 11'})
        out = self.run_rows([parent, half])
        self.assertEqual(out[1]['Status'], 'Fail')
        self.assertIn('Farmer Address is missing', out[1]['Response'])

    def test_empty_farmer_columns_with_no_row_above_still_fails(self):
        orphan = dict((c, '') for c in mod.FARMER_COLUMNS)
        orphan.update({'Asset Name': 'Orphan', 'Declared Area': '1', 'Asset Address': 'A',
                       'Asset Country': 'India', 'Project ID': '3370902'})
        out = self.run_rows([orphan])
        self.assertEqual(self.session.calls, [], 'nothing is sent for an orphan row')
        self.assertEqual(out[0]['Status'], 'Fail')
        self.assertIn('Farmer Name is missing', out[0]['Response'])

    def test_farmer_columns_cover_every_column_the_farmer_payload_reads(self):
        self.assertEqual(mod.FARMER_COLUMNS,
                         ['Farmer Name', 'AssignedTo User ID', 'Farmer Address',
                          'Farmer Country', 'Farmer District', 'Farmer Village'])
        for key_column in mod.FARMER_KEY_COLUMNS:
            self.assertIn(key_column, mod.FARMER_COLUMNS)

    # -- 4. the shared flow is really shared -----------------------------
    def test_common_section_is_identical_to_the_default_variant(self):
        def common(path):
            text = io.open(path, encoding='utf-8', newline='').read()
            self.assertIn(COMMON_MARKER.replace('\n', text_newline(text)), text,
                          '%s has no COMMON FLOW marker' % os.path.basename(path))
            return text[text.index('# COMMON FLOW'):]

        def text_newline(text):
            return '\r\n' if '\r\n' in text else '\n'

        self.assertEqual(common(SCRIPT), common(DEFAULT_SCRIPT),
                         'the COMMON FLOW section must be identical in every tenant variant - '
                         'a tenant only changes its own block above it')

    def test_optional_steps_behave_as_in_every_variant(self):
        out = self.run_rows([batmx_row()])[0]
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Pass')

        self.setUp()
        row = batmx_row(Coordinates='[[[77.10,12.90],[77.11,12.90],[77.11,12.91],[77.10,12.91],[77.10,12.90]]]')
        out = self.run_rows([row], steps=('areaAudit',))[0]
        self.assertEqual(out['Area Audit Status'], 'Pass', out.get('Response'))
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')

    # -- 5. registry agreement -------------------------------------------
    def test_registry_variant_matches_this_script(self):
        with io.open(os.path.join(ROOT, 'System', 'scripts_registry.json'), encoding='utf-8') as fh:
            registry = json.load(fh)
        entry = next(e for e in registry if e.get('name') == 'Deforestation Data Creation')
        variant = next(v for v in entry['tenantConfig']['variants'] if v['tenant'] == 'batmx')
        self.assertEqual(variant['filename'], os.path.basename(SCRIPT))
        self.assertEqual([c['name'] for c in variant['columns']], mod.INPUT_COLUMNS)
        self.assertEqual([c['name'] for c in variant['columns'] if c['type'] == 'Mandatory'],
                         mod.MANDATORY_COLUMNS)
        # the group's optional steps apply to this tenant's columns too
        for step in entry['optionalSteps']:
            for column in step['columns']:
                self.assertIn(column, [c['name'] for c in variant['columns']])


if __name__ == '__main__':
    unittest.main(verbosity=2)
