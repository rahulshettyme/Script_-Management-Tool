# CONFIG: isMultithreaded = True
# CONFIG: batchSize = 5
# EXPECTED_INPUT_COLUMNS: CA ID, CA Name, geoInfo, varietyId, sowingDate
"""
Area Audit + Edit CA (Combined)

Runs two existing standalone scripts, in this order, on the same CAs:
    1. Area Audit CA (v1)               - audits each CA with the boundary from 'geoInfo'
    2. Add or update Crop and DOS to CA - sets variety ('varietyId') and DOS ('sowingDate')

Input columns: CA ID, CA Name, geoInfo, varietyId, sowingDate
    The variety is addressed by ID, never by name: the same variety name (e.g. 'Default',
    'Other') exists under several crops, so a name lookup can resolve to the wrong crop's
    variety. No variety lookup is made anywhere in this flow.
    The export of 'Get PR related info from CA' can be uploaded as-is; its other columns
    (cropName, varietyName, srCropId, varietySrCropId) are ignored. That export carries no
    varietyId, so 'varietyId' is filled in the template only when the variety must change;
    left blank, the CA keeps its current variety.

The step scripts are byte-identical copies stored in 'master_components/'.
The Crop/DOS step uses its OWN private copy ('PR_Add_or_update_Crop_and_DOS_to_CA.py') so that
regenerating the standalone script cannot change this flow. They are NOT modified; this file
only builds each step's input rows and collects their results into one output row per input row.

Per row:
    - geoInfo empty                     -> Area Audit 'Skipped'
    - geoInfo not a GeoJSON object      -> Area Audit 'Fail' (step not called, so no random boundary is used)
    - varietyId and sowingDate empty    -> Crop/DOS 'Skipped'
    - sowingDate '2026-07-30T00:00:00.000+0000' is sent to the step as '2026-07-30'
The two steps are independent: a failed audit does not stop the Crop/DOS update.
"""
import os
import re
import json
import importlib.util

# Output rows are built here (one per input row); keep the large geoInfo input text out of the results.
SKIP_INPUT_MERGE = True

_COMPONENTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'master_components')

STEP_SCRIPTS = {
    'areaAudit': 'Area_Audit_CA.py',
    'editCa': 'PR_Add_or_update_Crop_and_DOS_to_CA.py',
}

STATUS_COLUMNS = ['Area Audit Status', 'Crop/DOS Status']

_loaded_modules = {}


def _load_step(step_key):
    """Loads a step script copy as its own module (isolated globals)."""
    if step_key not in _loaded_modules:
        filename = STEP_SCRIPTS[step_key]
        path = os.path.join(_COMPONENTS_DIR, filename)
        spec = importlib.util.spec_from_file_location(f"combined_step_{step_key}", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _loaded_modules[step_key] = module
    return _loaded_modules[step_key]


def _run_step(step_key, rows, token, env_config):
    """
    Runs one step script on its input rows.
    Returns result rows in the same order. If the script itself crashes
    (e.g. Area Audit's unit lookup fails), every row is marked Fail with the error.
    """
    if not rows:
        return []
    print(f"\n[COMBINED] ===== Step '{step_key}' ({STEP_SCRIPTS[step_key]}) : {len(rows)} row(s) =====", flush=True)
    try:
        results = _load_step(step_key).run(rows, token, env_config)
        if not isinstance(results, list) or len(results) != len(rows):
            raise RuntimeError(f"Unexpected result from {STEP_SCRIPTS[step_key]}: {type(results).__name__}")
        return [r if isinstance(r, dict) else {'Status': 'Fail', 'Response': str(r)} for r in results]
    except Exception as e:
        print(f"[COMBINED] Step '{step_key}' crashed: {e}", flush=True)
        return [{**row, 'Status': 'Fail', 'Response': f"{STEP_SCRIPTS[step_key]} error: {e}"} for row in rows]


def _is_pass(result):
    return str((result or {}).get('Status', '')).strip().lower() in ('pass', 'success', 'passed', 'true')


def _message(result):
    result = result or {}
    return str(result.get('Response') or result.get('API_Response') or '').strip()


def _is_blank(value):
    return value is None or str(value).strip().lower() in ('', 'none', 'nan', 'null')


def _clean_id(value):
    if _is_blank(value):
        return None
    text = str(value).strip()
    try:
        return str(int(float(text)))
    except (ValueError, TypeError):
        return text


def _as_number(value):
    """'4154606' / 4154606.0 -> 4154606 (numeric IDs as an Excel import would give them); other values unchanged."""
    text = _clean_id(value) or ''
    return int(text) if text.isdigit() else value


def _geo_info_text(value):
    """
    Returns (geojson_text, error). The Area Audit step only uses a direct GeoJSON when the
    'Coordinates' value is a JSON string of an object with a 'type'; anything else would make it
    generate a random square, so invalid values are rejected here instead.
    """
    if isinstance(value, dict):
        parsed = value
    else:
        try:
            parsed = json.loads(str(value).strip())
        except (ValueError, TypeError):
            return None, 'geoInfo is not valid JSON'
    if not isinstance(parsed, dict) or 'type' not in parsed:
        return None, "geoInfo is not a GeoJSON object (missing 'type')"
    return json.dumps(parsed), None


def _dos_value(value):
    """'2026-07-30T00:00:00.000+0000' -> '2026-07-30' (the step's 'YYYY-MM-DD' column); other values unchanged."""
    if _is_blank(value):
        return ''
    match = re.match(r'^\s*(\d{4}-\d{2}-\d{2})', str(value))
    return match.group(1) if match else value


def _log_inputs(step_key, rows, columns):
    """Prints the key input values of a step so IDs are visible in the run log."""
    for i, row in enumerate(rows, 1):
        values = ', '.join(f"{c}={row.get(c)!r}" for c in columns)
        print(f"[COMBINED] {step_key} input {i}/{len(rows)}: {values}", flush=True)


def run(data, token, env_config):
    records = []
    for row in data:
        ca_id = _clean_id(row.get('CA ID'))
        variety_id = _clean_id(row.get('varietyId')) or ''
        records.append({
            'CA ID': ca_id or '',
            'CA Name': '' if _is_blank(row.get('CA Name')) else row.get('CA Name'),
            'Variety ID': variety_id,
            'DOS': _dos_value(row.get('sowingDate')),
            'Audited Area': '',
            '_geo': row.get('geoInfo'),
            '_messages': [] if ca_id else ['CA ID is missing'],
        })

    # ---------------- STEP 1: AREA AUDIT (v1) ----------------
    todo = []
    for r in records:
        if not r['CA ID']:
            r['Area Audit Status'] = 'Fail'
        elif _is_blank(r['_geo']):
            r['Area Audit Status'] = 'Skipped'
        else:
            geo_text, error = _geo_info_text(r['_geo'])
            if error:
                r['Area Audit Status'] = 'Fail'
                r['_messages'].append(f"Area Audit: {error}")
            else:
                r['_geo_text'] = geo_text
                todo.append(r)
    audit_rows = [{'CAName': r['CA Name'], 'CA_ID': _as_number(r['CA ID']), 'Coordinates': r['_geo_text']} for r in todo]
    _log_inputs('areaAudit', audit_rows, ['CAName', 'CA_ID'])
    for r, res in zip(todo, _run_step('areaAudit', audit_rows, token, env_config)):
        ok = _is_pass(res)
        r['Area Audit Status'] = 'Pass' if ok else 'Fail'
        r['Audited Area'] = res.get('AuditedArea', '') if ok else ''
        if not ok:
            r['_messages'].append(f"Area Audit: {_message(res)}")

    # ---------------- STEP 2: CROP & DOS (independent of step 1) ----------------
    todo = []
    for r in records:
        if not r['CA ID']:
            r['Crop/DOS Status'] = 'Fail'
        elif not r['Variety ID'] and _is_blank(r['DOS']):
            r['Crop/DOS Status'] = 'Skipped'
        else:
            todo.append(r)
    edit_rows = [{
        'CA Name': r['CA Name'],
        'CA ID': _as_number(r['CA ID']),
        'Variety ID': _as_number(r['Variety ID']),
        'Date of Sowing (YYYY-MM-DD)': r['DOS'],
    } for r in todo]
    _log_inputs('editCa', edit_rows, ['CA Name', 'CA ID', 'Variety ID', 'Date of Sowing (YYYY-MM-DD)'])
    for r, res in zip(todo, _run_step('editCa', edit_rows, token, env_config)):
        ok = _is_pass(res)
        r['Crop/DOS Status'] = 'Pass' if ok else 'Fail'
        if not ok:
            r['_messages'].append(f"Crop/DOS: {_message(res)}")

    # ---------------- FINAL OUTPUT ----------------
    output = []
    for r in records:
        ran = [r[c] for c in STATUS_COLUMNS if r[c] != 'Skipped']
        all_ok = bool(ran) and all(s == 'Pass' for s in ran)
        if not ran and not r['_messages']:
            r['_messages'].append('Nothing to apply: geoInfo, varietyId and sowingDate are empty')
        crop_ok = r['Crop/DOS Status'] == 'Pass'
        row = {
            'CA ID': r['CA ID'],
            'CA Name': r['CA Name'],
            'Audited Area': r['Audited Area'],
            'Variety ID': r['Variety ID'] if crop_ok else '',
            'DOS': r['DOS'] if crop_ok else '',
        }
        for c in STATUS_COLUMNS:
            row[c] = r[c]
        row['Status'] = 'Pass' if all_ok else 'Fail'
        row['Response'] = '; '.join(r['_messages']) if r['_messages'] else 'Success'
        output.append(row)
    return output
