"""
Internal regression test (not deployed). Run from project root:
    python "Internal Tests/python/test_area_audit_edit_ca_combined.py"

Runs the REAL combined script (PR_Data_Creation_Add_Area_audit_DOS_and_Crop_to_CA.py) with its REAL
(unchanged) step copies (master_components/Area_Audit_CA.py and the script's own private copy
master_components/PR_Add_or_update_Crop_and_DOS_to_CA.py) and requests patched in-process (no network).
Input rows are shaped like the 'Get PR related info from CA' export, plus the 'varietyId' column the
template adds. Checks the exact Area Audit / CA update payloads, skip rules and the output row.
Variety is addressed BY ID: the test asserts no variety-name lookup is ever called, because the same
name (e.g. 'Default') exists under several crops and a lookup could pick the wrong crop's variety.
"""
import importlib.util
import json
import os
import sys
import unittest

# The step scripts log with emoji; the real runner always spawns Python with PYTHONIOENCODING=utf-8
# (backend/api.js) and so does run_regression.py. Match that here so a direct run works on a cp1252 console.
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPTS = os.path.join(ROOT, 'Converted Scripts')
sys.path[:0] = [ROOT, SCRIPTS]

import requests  # noqa: E402  (the copies do `import requests`; same module object)

GEO = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": {
    "type": "MultiPolygon", "coordinates": [[[[77.5, 12.9], [77.501, 12.9], [77.501, 12.901], [77.5, 12.901], [77.5, 12.9]]]]}}]}
CROPS = [{'id': 22, 'name': 'Cotton', 'children': [{'id': 3500001, 'name': 'RS EY System'}]}]


def export_row(**overrides):
    """A row as exported by 'Get PR related info from CA' (and read back by SheetJS)."""
    row = {'CA ID': 4154606, 'CA Name': 'RS EY Cotton CA 2', 'geoInfo': json.dumps(GEO), 'cropName': 'Cotton',
           'varietyName': 'RS EY System', 'varietyId': 3500001, 'srCropId': 22, 'varietySrCropId': 22,
           'sowingDate': '2026-07-30T00:00:00.000+0000'}
    row.update(overrides)
    return row


class FakeResp:
    def __init__(self, payload, status=200):
        self._p, self.status_code, self.ok = payload, status, 200 <= status < 300
        self.text = json.dumps(payload)

    def json(self):
        return self._p


class CombinedTests(unittest.TestCase):
    def setUp(self):
        self.calls = []            # (method, url, json body)
        self.fail_audit_put = False
        self.fail_user_info = False
        self._orig = (requests.get, requests.post, requests.put)

        def get(url, **kw):
            self.calls.append(('GET', url, None))
            if url.endswith('/users/user-info'):
                return FakeResp({'message': 'boom'}, 500) if self.fail_user_info else FakeResp({'companyId': 7})
            if '/companies/7' in url:
                return FakeResp({'data': {'preferences': {'areaUnits': 'Acre'}}})
            if 'unit-master' in url:
                return FakeResp({'unit-master': [{'id': 1, 'unitType': 'Area', 'name': 'Acre'}],
                                 'unit-conversion': [{'fromUnitId': 1, 'toUnitId': 1, 'unitType': 'Area', 'conversionFactor': 1}]})
            if '/croppable-areas/' in url:
                ca_id = int(url.rsplit('/', 1)[1])
                return FakeResp({'id': ca_id, 'usableArea': {'count': 1}, 'declaredArea': {'count': 1},
                                 'varietyId': 111, 'sowingDate': '2020-01-01T00:00:00.000+0000',
                                 'auditedArea': {'count': 1.5}, 'areaAudit': {'geoInfo': GEO}})
            return FakeResp({}, 404)

        def post(url, **kw):
            self.calls.append(('POST', url, kw.get('json')))
            if url.endswith('/geojson/area'):
                return FakeResp({'auditedArea': 1.5, 'latitude': 12.9005, 'longitude': 77.5005})
            if 'crops/details/filter' in url:
                return FakeResp(CROPS)
            return FakeResp({}, 404)

        def put(url, **kw):
            self.calls.append(('PUT', url, kw.get('json')))
            if url.endswith('/croppable-areas/area-audit'):
                return FakeResp({'message': 'Invalid geo'}, 400) if self.fail_audit_put else FakeResp({'message': 'Audited'})
            return FakeResp({})

        requests.get, requests.post, requests.put = get, post, put
        spec = importlib.util.spec_from_file_location(f'combined_under_test_{id(self)}',
                                                      os.path.join(SCRIPTS, 'PR_Data_Creation_Add_Area_audit_DOS_and_Crop_to_CA.py'))
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)

    def tearDown(self):
        requests.get, requests.post, requests.put = self._orig

    def run_rows(self, rows):
        return self.mod.run(rows, 'tok', {'apiBaseUrl': 'http://fake', 'batchSize': 1})

    def puts(self, suffix):
        return [c for c in self.calls if c[0] == 'PUT' and c[1].endswith(suffix)]

    # ---------------------------------------------------------------- happy path
    def test_export_row_runs_audit_then_crop_dos(self):
        out = self.run_rows([export_row()])
        audit, edit = self.puts('/area-audit'), self.puts('/croppable-areas')
        self.assertEqual(len(audit), 1)
        self.assertEqual(audit[0][2]['id'], 4154606)
        self.assertEqual(audit[0][2]['areaAudit']['geoInfo'], GEO)          # exported boundary used as-is
        self.assertEqual(len(edit), 1)
        self.assertEqual(edit[0][2]['sowingDate'], '2026-07-30T00:00:00.000+0000')
        self.assertEqual(edit[0][2]['varietyId'], 3500001)                  # ID used as given
        self.assertFalse(any('crops/details/filter' in c[1] for c in self.calls))   # never looked up by name
        put_order = [c[1] for c in self.calls if c[0] == 'PUT']
        self.assertTrue(put_order[0].endswith('/area-audit') and put_order[1].endswith('/croppable-areas'))
        self.assertEqual(out[0]['Area Audit Status'], 'Pass')
        self.assertEqual(out[0]['Crop/DOS Status'], 'Pass')
        self.assertEqual(out[0]['Status'], 'Pass')
        self.assertEqual(out[0]['Audited Area'], 1.5)
        self.assertEqual((out[0]['CA ID'], out[0]['CA Name']), ('4154606', 'RS EY Cotton CA 2'))
        self.assertEqual((out[0]['Variety ID'], out[0]['DOS']), ('3500001', '2026-07-30'))

    def test_output_columns_and_order(self):
        out = self.run_rows([export_row(), export_row(**{'CA ID': 4155003.0, 'CA Name': 'Second'})])
        self.assertEqual([r['CA ID'] for r in out], ['4154606', '4155003'])
        self.assertEqual(list(out[0]), ['CA ID', 'CA Name', 'Audited Area', 'Variety ID', 'DOS',
                                        'Area Audit Status', 'Crop/DOS Status', 'Status', 'Response'])
        self.assertEqual(sorted(c[2]['id'] for c in self.puts('/area-audit')), [4154606, 4155003])   # float id -> int
        self.assertTrue(self.mod.SKIP_INPUT_MERGE)

    def test_plain_date_dos_also_works(self):
        self.run_rows([export_row(sowingDate='2026-03-01')])
        self.assertEqual(self.puts('/croppable-areas')[0][2]['sowingDate'], '2026-03-01T00:00:00.000+0000')

    # ---------------------------------------------------------------- skip / fail rules
    def test_blank_geo_info_skips_audit_only(self):
        out = self.run_rows([export_row(geoInfo=None)])
        self.assertEqual(self.puts('/area-audit'), [])
        self.assertFalse(any(c[1].endswith('/geojson/area') for c in self.calls))
        self.assertEqual(out[0]['Area Audit Status'], 'Skipped')
        self.assertEqual(out[0]['Crop/DOS Status'], 'Pass')
        self.assertEqual(out[0]['Status'], 'Pass')

    def test_invalid_geo_info_never_audits_with_random_square(self):
        out = self.run_rows([export_row(geoInfo='{"type": "FeatureCollection", "features": [{"type"')])  # truncated
        self.assertEqual(self.puts('/area-audit'), [])
        self.assertEqual(out[0]['Area Audit Status'], 'Fail')
        self.assertIn('geoInfo', out[0]['Response'])
        self.assertEqual(out[0]['Crop/DOS Status'], 'Pass')
        self.assertEqual(out[0]['Status'], 'Fail')

    def test_blank_variety_and_dos_skips_crop_dos(self):
        out = self.run_rows([export_row(varietyId='', sowingDate=None)])
        self.assertEqual(self.puts('/croppable-areas'), [])
        self.assertEqual(out[0]['Crop/DOS Status'], 'Skipped')
        self.assertEqual(out[0]['Status'], 'Pass')

    def test_nothing_to_apply_is_fail(self):
        out = self.run_rows([export_row(geoInfo='', varietyId='', sowingDate='')])
        self.assertEqual([c for c in self.calls if c[0] == 'PUT'], [])
        self.assertEqual(out[0]['Status'], 'Fail')
        self.assertIn('Nothing to apply', out[0]['Response'])

    def test_missing_ca_id_calls_nothing(self):
        out = self.run_rows([export_row(**{'CA ID': None})])
        self.assertEqual(self.calls, [])
        self.assertEqual((out[0]['Area Audit Status'], out[0]['Crop/DOS Status'], out[0]['Status']), ('Fail', 'Fail', 'Fail'))
        self.assertIn('CA ID is missing', out[0]['Response'])

    def test_audit_failure_does_not_block_crop_dos(self):
        self.fail_audit_put = True
        out = self.run_rows([export_row()])
        self.assertEqual(out[0]['Area Audit Status'], 'Fail')
        self.assertIn('Area Audit: Invalid geo', out[0]['Response'])
        self.assertEqual(out[0]['Crop/DOS Status'], 'Pass')
        self.assertEqual(out[0]['Status'], 'Fail')

    # ------------------------------------------------- variety by ID (never by name)
    def test_blank_variety_id_leaves_current_variety_untouched(self):
        """DOS only: the CA keeps the varietyId the GET returned - nothing is looked up or guessed."""
        out = self.run_rows([export_row(varietyId='')])
        body = self.puts('/croppable-areas')[0][2]
        self.assertEqual(body['varietyId'], 111)                      # untouched, not overwritten
        self.assertEqual(body['sowingDate'], '2026-07-30T00:00:00.000+0000')
        self.assertFalse(any('crops/details/filter' in c[1] for c in self.calls))
        self.assertEqual(out[0]['Crop/DOS Status'], 'Pass')
        self.assertEqual(out[0]['Variety ID'], '')

    def test_variety_name_column_is_ignored(self):
        """The export's varietyName must never drive the update - only varietyId does."""
        out = self.run_rows([export_row(varietyName='Default', varietyId='')])
        self.assertEqual(self.puts('/croppable-areas')[0][2]['varietyId'], 111)
        self.assertFalse(any('crops/details/filter' in c[1] for c in self.calls))
        self.assertEqual(out[0]['Variety ID'], '')

    def test_excel_float_variety_id_is_sent_as_int(self):
        """SheetJS reads a numeric ID cell as 3500001.0; the API must get 3500001."""
        out = self.run_rows([export_row(varietyId=3500001.0)])
        self.assertEqual(self.puts('/croppable-areas')[0][2]['varietyId'], 3500001)
        self.assertEqual(out[0]['Variety ID'], '3500001')

    def test_crop_dos_put_carries_the_audit_from_step_1(self):
        """Step 2 PUTs the CA it just GET-ed, so the area audit written by step 1 is not wiped."""
        self.run_rows([export_row()])
        body = self.puts('/croppable-areas')[0][2]
        self.assertEqual(body['auditedArea'], {'count': 1.5})
        self.assertEqual(body['areaAudit']['geoInfo'], GEO)

    def test_audit_setup_crash_marks_rows_fail(self):
        self.fail_user_info = True        # Area Audit v1 raises before processing any row
        out = self.run_rows([export_row()])
        self.assertEqual(out[0]['Area Audit Status'], 'Fail')
        self.assertIn('Area_Audit_CA.py error', out[0]['Response'])
        self.assertEqual(out[0]['Crop/DOS Status'], 'Pass')


if __name__ == '__main__':
    unittest.main(verbosity=2)
