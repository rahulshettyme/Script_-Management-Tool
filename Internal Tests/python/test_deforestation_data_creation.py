"""
Internal regression test (not deployed). Run from project root:
    python "Internal Tests/python/test_deforestation_data_creation.py"

Runs the REAL tenant variant script 'Deforestation Data Creation' (tenant 'Default',
Converted Scripts/Deforestation_Data_Creation_Default.py) with its HTTP session replaced
in-process (no network). Checks the five-step chain end to end: the exact payloads of every
API, the mandatory-column guard, farmer de-duplication, the optional-step rules, the tenant
payload hook used by future tenant variants, and that no geocoding call is ever made.
"""
import importlib.util
import json
import os
import sys
import datetime
import unittest

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPTS = os.path.join(ROOT, 'Converted Scripts')
sys.path[:0] = [ROOT, SCRIPTS]

SCRIPT = os.path.join(SCRIPTS, 'Deforestation_Data_Creation_Default.py')

_spec = importlib.util.spec_from_file_location('deforestation_default', SCRIPT)
mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mod)

BASE = 'https://api.test.local'
POLYGON = '[[[77.10,12.90],[77.11,12.90],[77.11,12.91],[77.10,12.91],[77.10,12.90]]]'


def good_row(**overrides):
    row = {
        'Farmer Name': 'QA Farmer 001',
        'Farmer Code': 'QAF001',
        'Phone Number': '91 9876500001',
        'AssignedTo User ID': '10851',
        'Farmer Address': 'Bengaluru, Karnataka, India',
        'Asset Name': 'QA Asset 001',
        'Soil Type': 'Red Soil',
        'Irrigation Type': 'Drip',
        'Declared Area': '1',
        'Asset Address': 'Bengaluru, Karnataka, India',
        'Project ID': '3370902',
        'Coordinates': POLYGON,
        'Variety ID': 3500001,
        'Date of Sowing (YYYY-MM-DD)': '2026-01-15',
    }
    row.update(overrides)
    return row


class FakeResp(object):
    def __init__(self, payload, status=200):
        self._p = payload
        self.status_code = status
        self.ok = 200 <= status < 300
        self.text = json.dumps(payload)

    def json(self):
        return self._p

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError('HTTP %s' % self.status_code)


class FakeSession(object):
    """Stands in for requests.Session: records every call, answers from canned data."""

    def __init__(self):
        self.calls = []            # (METHOD, url, body)
        self.fail = {}             # path fragment -> (payload, status)
        self.next_farmer_id = 7001
        self.next_asset_id = 8001
        self.next_ca_id = 9001

    # -- helpers ---------------------------------------------------------
    def _failure(self, url):
        for fragment, response in self.fail.items():
            if fragment in url:
                return FakeResp(response[0], response[1])
        return None

    def get(self, url, **kw):
        self.calls.append(('GET', url, None))
        failed = self._failure(url)
        if failed:
            return failed
        if url.endswith('/users/user-info'):
            return FakeResp({'companyId': 1251})
        if '/companies/1251' in url:
            return FakeResp({'data': {'preferences': {'areaUnits': 'Hectare'}}})
        if 'unit-master' in url:
            return FakeResp({
                'unit-master': [
                    {'id': 1, 'unitType': 'Area', 'name': 'Acre'},
                    {'id': 2, 'unitType': 'Area', 'name': 'Hectare'},
                ],
                'unit-conversion': [
                    {'fromUnitId': 1, 'toUnitId': 2, 'unitType': 'Area', 'conversionFactor': 0.404686},
                ],
            })
        if url.endswith('/soil-types'):
            return FakeResp([{'id': 101, 'name': 'Red Soil'}, {'id': 102, 'name': 'Black Soil'}])
        if url.endswith('/irrigation-types'):
            return FakeResp([{'id': 201, 'name': 'Drip'}, {'id': 202, 'name': 'Rainfed'}])
        if '/croppable-areas/' in url:
            return FakeResp({
                'id': int(url.rsplit('/', 1)[1]),
                'name': 'CA',
                'usableArea': {'count': 0.4},
                'declaredArea': {'count': 1},
                'auditedArea': {'count': 0.4},
            })
        raise AssertionError('unexpected GET ' + url)

    def post(self, url, **kw):
        body = kw.get('json')
        if body is None and kw.get('files'):
            body = json.loads(kw['files']['dto'][1])
        self.calls.append(('POST', url, body))
        failed = self._failure(url)
        if failed:
            return failed
        if url.endswith('/api/farmers'):
            self.next_farmer_id += 1
            return FakeResp({'id': self.next_farmer_id})
        if url.endswith('/api/assets'):
            self.next_asset_id += 1
            return FakeResp({'id': self.next_asset_id})
        if url.endswith('/probable-assets'):
            return FakeResp({'recordsCompleted': 1, 'projectAssetIds': [5551]})
        if 'self-validate-project-assets' in url:
            self.next_ca_id += 1
            return FakeResp({'recordsCompleted': 1, 'croppableAreaIds': [self.next_ca_id]})
        if 'geojson/area' in url:
            return FakeResp({'auditedArea': 1.0, 'latitude': 12.9, 'longitude': 77.1})
        if 'crops/details/filter' in url:
            return FakeResp([{'id': 22, 'name': 'Cotton',
                              'children': [{'id': 3500001, 'name': 'RS EY System'}]}])
        raise AssertionError('unexpected POST ' + url)

    def put(self, url, **kw):
        self.calls.append(('PUT', url, kw.get('json')))
        failed = self._failure(url)
        if failed:
            return failed
        if url.endswith('/area-audit'):
            return FakeResp({'message': 'Area audited'})
        if url.endswith('/croppable-areas'):
            return FakeResp({'id': 9002})
        raise AssertionError('unexpected PUT ' + url)

    # -- assertions helpers ----------------------------------------------
    def urls(self):
        return [c[1] for c in self.calls]

    def body(self, method, fragment):
        for m, url, body in self.calls:
            if m == method and fragment in url:
                return body
        return None

    def body_exact(self, method, suffix):
        for m, url, body in self.calls:
            if m == method and url.endswith(suffix):
                return body
        return None

    def count(self, method, fragment):
        return len([1 for m, url, _ in self.calls if m == method and fragment in url])


class DeforestationDefaultTests(unittest.TestCase):
    def setUp(self):
        self.session = FakeSession()
        self.client = mod.Client(BASE, 'tok')
        self.client.session = self.session

    def run_rows(self, rows, workers=1, steps=('areaAudit', 'cropDos')):
        """Default: both optional steps on, i.e. the whole five-step chain."""
        return mod.run_flow(self.client, [dict(r) for r in rows], workers, set(steps))

    # -- 1. full chain ---------------------------------------------------
    def test_full_chain_payloads(self):
        out = self.run_rows([good_row()])[0]

        self.assertEqual(out['Status'], 'Pass', out.get('Response'))
        for column in mod.STATUS_COLUMNS:
            self.assertEqual(out[column], 'Pass')
        self.assertEqual(out['Farmer ID'], 7002)
        self.assertEqual(out['Asset ID'], 8002)
        self.assertEqual(out['CA ID'], 9002)
        self.assertEqual(out['Audited Area'], round(1.0 * 0.404686, 4))

        farmer = self.session.body('POST', '/api/farmers')
        self.assertEqual(farmer['firstName'], 'QA Farmer 001')
        self.assertEqual(farmer['farmerCode'], 'QAF001')
        self.assertEqual(farmer['data'], {'mobileNumber': '9876500001', 'countryCode': '+91'})
        self.assertEqual(farmer['assignedTo'], [{'id': 10851}])   # id only, no name
        # plain text address only - no geocoded components
        self.assertEqual(farmer['address'], {'formattedAddress': 'Bengaluru, Karnataka, India'})

        asset = self.session.body('POST', '/api/assets')
        self.assertEqual(asset['name'], 'QA Asset 001')
        self.assertEqual(asset['ownerId'], 7002)
        self.assertEqual(asset['soilType'], {'id': 101})
        self.assertEqual(asset['irrigationType'], {'id': 201})
        self.assertEqual(asset['declaredArea'], {'count': 1.0})
        self.assertEqual(asset['address'], {'formattedAddress': 'Bengaluru, Karnataka, India'})

        self.assertEqual(self.session.body('POST', '/probable-assets'), [8002])
        self.assertEqual(self.session.body('POST', 'self-validate-project-assets'), [5551])
        assign_url = [u for u in self.session.urls() if 'probable-assets' in u][0]
        self.assertIn('/projects/3370902/probable-assets', assign_url)

        geo = self.session.body('POST', 'geojson/area')
        self.assertEqual(geo['type'], 'FeatureCollection')
        self.assertEqual(geo['features'][0]['geometry']['type'], 'MultiPolygon')
        self.assertEqual(len(geo['features'][0]['geometry']['coordinates'][0][0]), 5)

        audit = self.session.body('PUT', '/area-audit')
        self.assertEqual(audit['id'], 9002)
        self.assertTrue(audit['cropAudited'])
        self.assertAlmostEqual(audit['auditedArea']['count'], 0.404686)
        self.assertAlmostEqual(audit['usableArea']['count'], 0.404686)
        self.assertEqual(audit['areaAudit']['channel'], 'mobile')
        self.assertEqual(audit['areaAudit']['geoInfo'], geo)

        ca = self.session.body_exact('PUT', '/croppable-areas')
        self.assertEqual(ca['varietyId'], 3500001)
        self.assertEqual(ca['sowingDate'], '2026-01-15T00:00:00.000+0000')
        # the area audit written one step earlier must not be erased
        self.assertEqual(ca['usableAreaCount'], 0.4)
        self.assertEqual(ca['declaredAreaCount'], 1)
        self.assertEqual(ca['auditedAreaCount'], 0.4)
        self.assertEqual(ca['caLinkFarmers'], [])

    def test_no_geocoding_call_anywhere(self):
        self.run_rows([good_row()])
        for url in self.session.urls():
            self.assertNotIn('maps.googleapis', url)
            self.assertNotIn('geocode', url.lower())

    def test_blank_address_sends_no_address_object(self):
        self.run_rows([good_row(**{'Farmer Address': '', 'Asset Address': ''})])
        self.assertIsNone(self.session.body('POST', '/api/farmers')['address'])
        self.assertIsNone(self.session.body('POST', '/api/assets')['address'])

    # -- 2. per-step guard: a missing value stops ITS OWN step only -------
    def test_missing_farmer_value_stops_the_whole_row(self):
        """The farmer is the row: without it there is nothing to create."""
        row = good_row(**{'Farmer Code': '', 'Phone Number': '9876500001'})
        out = self.run_rows([row])[0]

        self.assertEqual(self.session.calls, [])
        self.assertEqual(out['Farmer Status'], 'Fail')
        for column in ['Asset Status', 'Validate Status', 'Area Audit Status',
                       'Crop Status', 'DOS Status']:
            self.assertEqual(out[column], 'Skipped', column)
        self.assertEqual(out['Status'], 'Fail')
        self.assertIn('Farmer Code is missing', out['Response'])
        self.assertIn('Phone Number must look like', out['Response'])

    def test_missing_asset_value_still_creates_the_farmer(self):
        """Asset details missing -> add the farmer, skip the asset and the rest."""
        out = self.run_rows([good_row(**{'Asset Name': '', 'Soil Type': '',
                                         'Irrigation Type': '', 'Declared Area': ''})])[0]
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertTrue(out['Farmer ID'])
        self.assertEqual(out['Asset Status'], 'Fail')
        self.assertEqual(out['Validate Status'], 'Skipped')
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Fail')
        self.assertEqual(self.session.count('POST', '/api/farmers'), 1)
        self.assertEqual(self.session.count('POST', '/api/assets'), 0)
        self.assertIn('Asset Name is missing', out['Response'])

    def test_half_filled_asset_is_failed_without_any_call(self):
        """Some asset cells filled, some not: a data mistake, not an omission.
        It is failed with our own message and the API is never called."""
        out = self.run_rows([good_row(**{'Declared Area': ''})])[0]
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertEqual(out['Asset Status'], 'Fail')
        self.assertEqual(self.session.count('POST', '/api/assets'), 0)
        self.assertIn('Declared Area is missing', out['Response'])

    def test_missing_project_id_still_creates_farmer_and_asset(self):
        out = self.run_rows([good_row(**{'Project ID': ''})])[0]
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertEqual(out['Asset Status'], 'Pass')
        self.assertTrue(out['Asset ID'])
        self.assertEqual(out['Validate Status'], 'Fail')
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Fail')
        self.assertIn('Project ID is missing', out['Response'])

    def test_missing_coordinates_skips_only_the_area_audit(self):
        out = self.run_rows([good_row(Coordinates='')])[0]
        self.assertEqual(out['Validate Status'], 'Pass')
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Crop Status'], 'Pass')
        self.assertEqual(out['DOS Status'], 'Pass')
        self.assertEqual(out['Status'], 'Partial')
        self.assertIn('Coordinates not provided', out['Response'])
        self.assertIsNone(self.session.body('PUT', '/area-audit'))
        self.assertIsNotNone(self.session.body_exact('PUT', '/croppable-areas'))

    def test_missing_variety_still_sets_the_date_of_sowing(self):
        out = self.run_rows([good_row(**{'Variety ID': ''})])[0]
        self.assertEqual(out['Area Audit Status'], 'Pass')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Pass')
        self.assertEqual(out['Status'], 'Partial')
        ca = self.session.body_exact('PUT', '/croppable-areas')
        self.assertEqual(ca['sowingDate'], '2026-01-15T00:00:00.000+0000')
        self.assertNotIn('varietyId', ca)
        self.assertIn('Variety ID not provided', out['Response'])

    def test_missing_date_of_sowing_still_sets_the_variety(self):
        out = self.run_rows([good_row(**{'Date of Sowing (YYYY-MM-DD)': ''})])[0]
        self.assertEqual(out['Area Audit Status'], 'Pass')
        self.assertEqual(out['Crop Status'], 'Pass')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Partial')
        ca = self.session.body_exact('PUT', '/croppable-areas')
        self.assertEqual(ca['varietyId'], 3500001)
        self.assertNotIn('sowingDate', ca)

    def test_neither_variety_nor_date_makes_no_call(self):
        out = self.run_rows([good_row(**{'Variety ID': '',
                                         'Date of Sowing (YYYY-MM-DD)': ''})])[0]
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Partial')
        self.assertIsNone(self.session.body_exact('PUT', '/croppable-areas'))

    def test_bad_coordinates_fail_only_the_area_audit(self):
        """A value that IS there but cannot be used is a Fail, not a skip - and
        the step is still never attempted."""
        out = self.run_rows([good_row(Coordinates='not json')])[0]
        self.assertEqual(out['Area Audit Status'], 'Fail')
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertEqual(out['Asset Status'], 'Pass')
        self.assertEqual(out['Crop Status'], 'Pass')
        self.assertEqual(out['Status'], 'Partial')
        self.assertIn('Coordinates is not valid JSON', out['Response'])
        self.assertIsNone(self.session.body('PUT', '/area-audit'))

    def test_bad_date_fails_only_the_date_of_sowing(self):
        out = self.run_rows([good_row(**{'Date of Sowing (YYYY-MM-DD)': '31st Jan'})])[0]
        self.assertEqual(out['DOS Status'], 'Fail')
        self.assertEqual(out['Crop Status'], 'Pass')
        self.assertEqual(out['Area Audit Status'], 'Pass')
        self.assertEqual(out['Status'], 'Partial')
        self.assertIn('is not a usable date', out['Response'])
        ca = self.session.body_exact('PUT', '/croppable-areas')
        self.assertEqual(ca['varietyId'], 3500001)
        self.assertNotIn('sowingDate', ca)

    def test_a_complete_row_is_never_partial(self):
        out = self.run_rows([good_row()])[0]
        self.assertEqual(out['Status'], 'Pass')
        self.assertEqual(out['Response'], 'Success')

    # -- 3. farmer de-duplication ----------------------------------------
    def test_same_farmer_code_creates_one_farmer(self):
        rows = [good_row(), good_row(**{'Asset Name': 'QA Asset 002'})]
        out = self.run_rows(rows)
        self.assertEqual(self.session.count('POST', '/api/farmers'), 1)
        self.assertEqual(out[0]['Farmer ID'], out[1]['Farmer ID'])
        self.assertEqual(self.session.count('POST', '/api/assets'), 2)
        self.assertTrue(all(r['Status'] == 'Pass' for r in out))

    # -- 4. failure cascade ----------------------------------------------
    def test_asset_failure_skips_later_steps(self):
        self.session.fail['/api/assets'] = ({'message': 'asset exists'}, 400)
        out = self.run_rows([good_row()])[0]
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertEqual(out['Asset Status'], 'Fail')
        self.assertEqual(out['Validate Status'], 'Skipped')
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Fail')
        self.assertEqual(out['Response'], 'Asset: Failed to create asset: HTTP 400: asset exists')

    def test_unknown_soil_type_is_reported(self):
        out = self.run_rows([good_row(**{'Soil Type': 'Moon Dust'})])[0]
        self.assertEqual(out['Asset Status'], 'Fail')
        self.assertIn("Soil Type 'Moon Dust' not found", out['Response'])

    def test_coordinates_accept_a_space_separated_ring(self):
        """Several tenants export the boundary as ONE ring with the points
        separated by spaces and lon/lat by a comma. That is not JSON, so it has
        to be read separately."""
        cell = ("[[-105.24630833333,21.869955555556 -105.24604166667,21.869097222222 "
                "-105.24565,21.868186111111 -105.24283888889,21.869586111111 "
                "-105.244925,21.872313888889 -105.24558888889,21.871675 "
                "-105.24543055556,21.870075 -105.24630833333,21.869955555556]]")
        payload, error = mod.parse_coordinates(cell)
        self.assertIsNone(error)
        geometry = payload['features'][0]['geometry']
        self.assertEqual(geometry['type'], 'MultiPolygon')
        ring = geometry['coordinates'][0][0]
        self.assertEqual(len(ring), 8)
        self.assertEqual(ring[0], [-105.24630833333, 21.869955555556])
        self.assertEqual(ring[0], ring[-1], 'the ring stays closed')

    def test_an_open_space_separated_ring_is_closed(self):
        payload, error = mod.parse_coordinates('[[1,2 3,4 5,6]]')
        self.assertIsNone(error)
        ring = payload['features'][0]['geometry']['coordinates'][0][0]
        self.assertEqual(ring, [[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [1.0, 2.0]])

    def test_space_separated_ring_without_brackets(self):
        payload, error = mod.parse_coordinates('1,2 3,4 5,6 1,2')
        self.assertIsNone(error)
        self.assertEqual(len(payload['features'][0]['geometry']['coordinates'][0][0]), 4)

    def test_json_coordinates_still_work_exactly_as_before(self):
        payload, error = mod.parse_coordinates('[[[1,2],[3,4],[5,6],[1,2]]]')
        self.assertIsNone(error)
        self.assertEqual(payload['features'][0]['geometry']['coordinates'],
                         [[[[1, 2], [3, 4], [5, 6], [1, 2]]]])

    def test_rubbish_coordinates_still_fail(self):
        for junk in ['not coordinates', '[[1,2 3]]', '[[1,2 x,y]]', '[[1,2]]', '[[]]', '']:
            _, error = mod.parse_coordinates(junk)
            self.assertIsNotNone(error, repr(junk))

    def test_date_of_sowing_accepts_what_excel_hands_over(self):
        """A date cell reaches the script as an Excel serial number, not as text:
        the page reads the workbook raw, so 2026-12-01 typed into Excel and shown
        as '01-12-26' arrives as 46357."""
        expected = '2026-12-01T00:00:00.000+0000'
        for value in [46357, 46357.0, '46357', '2026-12-01', '01-12-2026', '01-12-26',
                      datetime.datetime(2026, 12, 1), datetime.date(2026, 12, 1)]:
            self.assertEqual(mod.parse_sowing_date(value), expected, repr(value))
        for junk in ['', None, 'next tuesday', '2026-13-45', 0, 9999999]:
            self.assertIsNone(mod.parse_sowing_date(junk), repr(junk))

    def test_excel_serial_date_runs_the_crop_step(self):
        out = self.run_rows([good_row(**{'Date of Sowing (YYYY-MM-DD)': 46357})])[0]
        self.assertEqual(out['Status'], 'Pass', out.get('Response'))
        self.assertEqual(self.session.body_exact('PUT', '/croppable-areas')['sowingDate'],
                         '2026-12-01T00:00:00.000+0000')

    def test_variety_id_must_be_numeric(self):
        """The variety id is taken from the sheet as-is; there is no lookup by name."""
        out = self.run_rows([good_row(**{'Variety ID': 'RS EY System'})])[0]
        self.assertEqual(out['Crop Status'], 'Fail')
        self.assertEqual(out['DOS Status'], 'Pass')
        self.assertEqual(out['Status'], 'Partial')
        self.assertIn('Variety ID must be the numeric variety id', out['Response'])
        self.assertNotIn('varietyId', self.session.body_exact('PUT', '/croppable-areas'))

    def test_variety_id_reaches_the_ca_without_a_lookup(self):
        out = self.run_rows([good_row(**{'Variety ID': 4242})])[0]
        self.assertEqual(out['Crop Status'], 'Pass', out.get('Response'))
        self.assertEqual(self.session.body_exact('PUT', '/croppable-areas')['varietyId'], 4242)
        self.assertFalse([c for c in self.session.calls if 'crops/details/filter' in c[1]],
                         'no variety lookup call is made any more')

    # -- 5. lookups are cached -------------------------------------------
    def test_master_lookups_fetched_once_per_run(self):
        self.run_rows([good_row(), good_row(**{'Farmer Code': 'QAF002'})])
        self.assertEqual(self.session.count('GET', '/soil-types'), 1)
        self.assertEqual(self.session.count('GET', '/irrigation-types'), 1)
        self.assertEqual(self.session.count('GET', 'unit-master'), 1)
        self.assertEqual(self.session.count('GET', '/users/user-info'), 1)

    # -- 6. the tenant block (what a tenant variant rewrites) ------------
    def test_tenant_block_shape(self):
        self.assertEqual(mod.TENANT, 'Default')
        self.assertEqual([c['name'] for c in mod.SHEET_COLUMNS],
                         ['Farmer Name', 'Farmer Code', 'Phone Number', 'AssignedTo User ID',
                          'Farmer Address', 'Asset Name', 'Soil Type', 'Irrigation Type',
                          'Declared Area', 'Asset Address'])
        self.assertEqual([c['name'] for c in mod.SHEET_COLUMNS if not c['mandatory']],
                         ['Farmer Address', 'Asset Address'])
        self.assertEqual(mod.FARMER_KEY_COLUMNS, ['Farmer Code'])
        self.assertEqual(mod.AREA_AUDIT_EXTRAS, {})
        self.assertEqual(mod.CROPPABLE_AREA_EXTRAS, {})
        # the common flow adds the project and the optional-step columns
        self.assertEqual(mod.INPUT_COLUMNS[-4:],
                         ['Project ID', 'Coordinates', 'Variety ID',
                          'Date of Sowing (YYYY-MM-DD)'])

    def test_builders_are_the_only_payload_source(self):
        row = good_row()
        farmer, error = mod.build_farmer_payload(self.client, row)
        self.assertIsNone(error)
        self.assertEqual(sorted(farmer), ['address', 'assignedTo', 'data', 'farmerCode', 'firstName'])

        asset, error = mod.build_asset_payload(self.client, row, 7002)
        self.assertIsNone(error)
        self.assertEqual(sorted(asset),
                         ['address', 'data', 'declaredArea', 'irrigationType', 'name',
                          'ownerId', 'soilType'])
        self.assertEqual(asset['ownerId'], 7002)

        broken, error = mod.build_asset_payload(self.client, good_row(**{'Soil Type': 'Moon Dust'}), 1)
        self.assertIsNone(broken)
        self.assertIn("Soil Type 'Moon Dust' not found", error)

    def test_optional_step_extras_reach_their_payloads(self):
        """A tenant adding attributes to step 4 / step 5 only sets these dicts."""
        old_audit, old_ca = mod.AREA_AUDIT_EXTRAS, mod.CROPPABLE_AREA_EXTRAS
        try:
            mod.AREA_AUDIT_EXTRAS = {'channel': 'web', 'source': 'batch'}
            mod.CROPPABLE_AREA_EXTRAS = {'remarks': 'bulk'}
            self.run_rows([good_row()])
            audit = self.session.body('PUT', '/area-audit')['areaAudit']
            self.assertEqual(audit['channel'], 'web')
            self.assertEqual(audit['source'], 'batch')
            self.assertEqual(self.session.body_exact('PUT', '/croppable-areas')['remarks'], 'bulk')
        finally:
            mod.AREA_AUDIT_EXTRAS, mod.CROPPABLE_AREA_EXTRAS = old_audit, old_ca

    # -- 7. runner contract ----------------------------------------------
    def test_run_without_base_url_fails_rows_without_calling_anything(self):
        original = mod.Client
        try:
            mod.Client = lambda *a, **kw: self.fail('Client must not be built without a base url')
            out = mod.run([good_row()], 'tok', {})
        finally:
            mod.Client = original
        self.assertEqual(out[0]['Status'], 'Fail')
        self.assertIn('API base URL not found', out[0]['Response'])

    def test_run_returns_one_row_per_input_in_order(self):
        original = mod.Client
        session = self.session

        class _Client(original):
            def __init__(self, base_url, token):
                original.__init__(self, base_url, token)
                self.session = session

        try:
            mod.Client = _Client
            rows = [good_row(**{'Farmer Code': 'A', 'Asset Name': 'A1'}),
                    good_row(**{'Farmer Code': 'B', 'Asset Name': 'B1'})]
            out = mod.run(rows, 'tok', {'apiBaseUrl': BASE, 'batchSize': 2})
        finally:
            mod.Client = original
        self.assertEqual([r['Asset Name'] for r in out], ['A1', 'B1'])
        self.assertTrue(all(r['Status'] == 'Pass' for r in out))
        # internal bookkeeping never leaks into the result sheet
        self.assertNotIn('_messages', out[0])
        self.assertNotIn('_problems', out[0])
        # the tenant is not an output column (it is in the run log only)
        self.assertNotIn('Tenant', out[0])
        self.assertNotIn('Tenant', mod.RESULT_COLUMNS)

    def test_declared_columns_match_the_registry_entry(self):
        with open(os.path.join(ROOT, 'System', 'scripts_registry.json'), encoding='utf-8') as fh:
            registry = json.load(fh)
        entry = next(e for e in registry if e.get('name') == 'Deforestation Data Creation')
        variant = next(v for v in entry['tenantConfig']['variants'] if v['tenant'] == 'Default')
        self.assertEqual(variant['filename'], os.path.basename(SCRIPT))
        self.assertEqual([c['name'] for c in entry['columns']], mod.INPUT_COLUMNS)
        mandatory = [c['name'] for c in entry['columns'] if c['type'] == 'Mandatory']
        self.assertEqual(mandatory, mod.MANDATORY_COLUMNS)
        self.assertEqual(entry['outputColumns'], mod.RESULT_COLUMNS)

    # -- 8. optional steps: Area Audit and Crop/DOS ----------------------
    def test_optional_steps_are_off_by_default(self):
        """No selection -> steps 4 and 5 never run and never fail the row."""
        out = mod.run_flow(self.client, [good_row()], 1)[0]
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertEqual(out['Asset Status'], 'Pass')
        self.assertEqual(out['Validate Status'], 'Pass')
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Pass')
        self.assertEqual(out['Response'], 'Success')
        self.assertIsNone(self.session.body('POST', 'geojson/area'))
        self.assertIsNone(self.session.body('PUT', '/area-audit'))
        self.assertIsNone(self.session.body_exact('PUT', '/croppable-areas'))

    def test_sheet_without_the_unselected_columns_still_runs(self):
        """An imported template exported without the optional columns must not fail."""
        row = good_row()
        for column in ['Coordinates', 'Variety ID', 'Date of Sowing (YYYY-MM-DD)']:
            del row[column]
        out = mod.run_flow(self.client, [row], 1)[0]
        self.assertEqual(out['Status'], 'Pass', out.get('Response'))
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')

    def test_unselected_step_columns_are_not_mandatory(self):
        self.assertEqual(mod.mandatory_columns(set()),
                         [c for c in mod.MANDATORY_COLUMNS if c not in mod.OPTIONAL_STEP_COLUMNS])
        self.assertIn('Coordinates', mod.mandatory_columns({'areaAudit'}))
        self.assertNotIn('Variety ID', mod.mandatory_columns({'areaAudit'}))
        self.assertIn('Variety ID', mod.mandatory_columns({'cropDos'}))
        self.assertIn('Date of Sowing (YYYY-MM-DD)', mod.mandatory_columns({'cropDos'}))
        self.assertEqual(mod.mandatory_columns({'areaAudit', 'cropDos'}), mod.MANDATORY_COLUMNS)

    def test_selected_step_with_no_column_in_the_sheet_still_creates_the_row(self):
        """The Coordinates column itself is absent while Area Audit is ticked:
        the chain still runs and the row is Partial, not thrown away."""
        row = good_row()
        del row['Coordinates']
        out = mod.run_flow(self.client, [row], 1, {'areaAudit'})[0]
        self.assertEqual(out['Farmer Status'], 'Pass')
        self.assertEqual(out['Asset Status'], 'Pass')
        self.assertEqual(out['Validate Status'], 'Pass')
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertIn('Coordinates not provided', out['Response'])
        self.assertEqual(out['Status'], 'Partial')

    def test_only_area_audit_selected(self):
        out = mod.run_flow(self.client, [good_row()], 1, {'areaAudit'})[0]
        self.assertEqual(out['Area Audit Status'], 'Pass')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Pass')
        self.assertIsNotNone(self.session.body('PUT', '/area-audit'))
        self.assertIsNone(self.session.body_exact('PUT', '/croppable-areas'))

    def test_only_crop_dos_selected(self):
        out = mod.run_flow(self.client, [good_row()], 1, {'cropDos'})[0]
        self.assertEqual(out['Area Audit Status'], 'Skipped')
        self.assertEqual(out['Crop Status'], 'Pass')
        self.assertEqual(out['DOS Status'], 'Pass')
        self.assertEqual(out['Status'], 'Pass')
        self.assertIsNone(self.session.body('PUT', '/area-audit'))
        self.assertIsNotNone(self.session.body_exact('PUT', '/croppable-areas'))

    def test_bad_value_in_an_unselected_column_is_ignored(self):
        out = mod.run_flow(self.client, [good_row(Coordinates='not json')], 1, {'cropDos'})[0]
        self.assertEqual(out['Status'], 'Pass', out.get('Response'))

    def test_enabled_steps_parses_what_the_page_sends(self):
        self.assertEqual(mod.enabled_steps({}), set())
        self.assertEqual(mod.enabled_steps(None), set())
        self.assertEqual(mod.enabled_steps({'optionalSteps': []}), set())
        self.assertEqual(mod.enabled_steps({'optionalSteps': ['areaAudit']}), {'areaAudit'})
        self.assertEqual(mod.enabled_steps({'optionalSteps': 'areaAudit, cropDos'}),
                         {'areaAudit', 'cropDos'})
        self.assertEqual(mod.enabled_steps({'optionalSteps': {'areaAudit': True, 'cropDos': False}}),
                         {'areaAudit'})
        self.assertEqual(mod.enabled_steps({'optionalSteps': ['nonsense']}), set())

    def test_run_passes_the_selected_steps_through(self):
        original = mod.Client
        session = self.session

        class _Client(original):
            def __init__(self, base_url, token):
                original.__init__(self, base_url, token)
                self.session = session

        try:
            mod.Client = _Client
            out = mod.run([good_row()], 'tok',
                          {'apiBaseUrl': BASE, 'optionalSteps': ['areaAudit']})[0]
        finally:
            mod.Client = original
        self.assertEqual(out['Area Audit Status'], 'Pass')
        self.assertEqual(out['Crop Status'], 'Skipped')
        self.assertEqual(out['DOS Status'], 'Skipped')
        self.assertEqual(out['Status'], 'Pass')

    def test_registry_declares_the_same_optional_steps(self):
        with open(os.path.join(ROOT, 'System', 'scripts_registry.json'), encoding='utf-8') as fh:
            registry = json.load(fh)
        entry = next(e for e in registry if e.get('name') == 'Deforestation Data Creation')
        declared = {s['key']: s for s in entry['optionalSteps']}
        self.assertEqual(sorted(declared), sorted(s['key'] for s in mod.OPTIONAL_STEPS))
        for step in mod.OPTIONAL_STEPS:
            self.assertEqual(declared[step['key']]['columns'], step['columns'])
            self.assertEqual(declared[step['key']]['statusColumns'], step['statuses'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
