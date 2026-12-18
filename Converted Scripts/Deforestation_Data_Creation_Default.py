# CONFIG: isMultithreaded = True
# CONFIG: batchSize = 5
# EXPECTED_INPUT_COLUMNS: Farmer Name, Farmer Code, Phone Number, AssignedTo User ID, Farmer Address, Asset Name, Soil Type, Irrigation Type, Declared Area, Asset Address, Project ID, Coordinates, Variety ID, Date of Sowing (YYYY-MM-DD)
"""
Deforestation Data Creation - tenant 'Default'
==============================================

One row of the sheet = one complete chain of fresh data:

    1. Add Farmer                  POST /services/farm/api/farmers
    2. Add Asset                   POST /services/farm/api/assets
    3. Assign + Validate to a      POST .../projects/{id}/probable-assets
       Project (this makes the CA) POST .../projects/{id}/self-validate-project-assets
    4. Area Audit (V1 logic)       PUT  .../croppable-areas/area-audit   OPTIONAL
    5. Crop (Variety) + Date       PUT  .../croppable-areas              OPTIONAL
       of Sowing on the CA

Steps 1-3 always run. Steps 4 and 5 are tick boxes on the bulk data page and are
OFF unless ticked (env_config['optionalSteps'], e.g. ["areaAudit", "cropDos"]).
A step that is off is not run, its status column reads 'Skipped', and ITS COLUMNS
ARE NOT MANDATORY - a sheet exported without them imports and runs cleanly.

Everything is new data: no existing farmer, no existing asset, no existing CA.
Every value the steps being run need comes from the sheet.

A MISSING VALUE ONLY STOPS ITS OWN STEP (2026-12-18). These sheets come from CS
data-creation requests of thousands of rows, so one blank cell must not throw
the whole row away: the script creates everything it CAN and names, per step,
what it could not. A step whose input is missing or unusable is NEVER ATTEMPTED
- no API call is made for it - and the row ends 'Partial', so the user can
finish those rows with the individual scripts in the tool, or in the web
application.

    missing in the sheet      what still runs                 row ends
    ----------------------    -----------------------------   --------
    a farmer column           nothing                         Fail
    an asset column           Farmer                          Fail
    Project ID                Farmer, Asset                   Fail
    Coordinates               all but the Area Audit          Partial
    Variety ID                all but the Crop                Partial
    Date of Sowing            all but the Date of Sowing      Partial

Farmer and asset values are mandatory: the row cannot exist without them. The
optional steps' values are not - they are simply not provided, and the row says
so instead of failing.

--------------------------------------------------------------------------
THIS IS A TENANT VARIANT
--------------------------------------------------------------------------
'Deforestation Data Creation' is a GROUP of scripts, one per tenant, picked in
the Tenant dropdown on the bulk data page. Every variant runs the SAME five
steps in the same order against the same APIs; only the payload attributes
differ.

To add a tenant:
    1. copy this file to 'Deforestation_Data_Creation_<Tenant>.py'
    2. change ONLY the TENANT PAYLOAD CONFIG block below (TENANT, the COLUMN_*
       names, SHEET_COLUMNS, FARMER_KEY_COLUMNS, FARMER_COLUMNS,
       farmer_problems, asset_problems, build_farmer_payload,
       build_asset_payload and the *_EXTRAS)
    3. add the variant to 'tenantConfig.variants' of the registry entry
       'Deforestation Data Creation' (System/scripts_registry.json)
Nothing below that block should need to change. Full process:
SOP/DEFORESTATION_DATA_CREATION_SOP.md.

--------------------------------------------------------------------------
INPUT COLUMNS (tenant 'Default')
--------------------------------------------------------------------------
    Farmer Name                  Add Farmer
    Farmer Code                  Add Farmer
    Phone Number                 Add Farmer     "91 9876543210"
    AssignedTo User ID           Add Farmer     numeric user id
    Farmer Address               Add Farmer     optional, plain text
    Asset Name                   Add Asset
    Soil Type                    Add Asset      name as in the app
    Irrigation Type              Add Asset      name as in the app
    Declared Area                Add Asset      number
    Asset Address                Add Asset      optional, plain text
    Project ID                   Assign+Validate
    Coordinates                  Area Audit     only when Area Audit is ticked;
                                                GeoJSON FeatureCollection or a
                                                polygon [[[lon,lat],...]]
    Variety ID                   Edit CA        only when Crop / DOS is ticked;
                                                the numeric id, not the name
    Date of Sowing (YYYY-MM-DD)  Edit CA        only when Crop / DOS is ticked

Addresses are sent as plain text (address.formattedAddress). There is no
geocoding and no Geocoding API key in this flow.

Rows repeating the same Farmer Code create that farmer ONCE (within the batch)
and hang every asset of those rows off it.

--------------------------------------------------------------------------
OUTPUT COLUMNS
--------------------------------------------------------------------------
    Farmer ID, Asset ID, CA ID, Audited Area,
    Farmer Status, Asset Status, Validate Status, Area Audit Status,
    Crop Status, DOS Status, Status, Response

Crop and Date of Sowing are ONE API call but TWO statuses: two inputs in the
sheet, two results in the download, so a row that got the variety but had no
date says exactly that.

A step status is:
    Pass      the step ran and succeeded
    Fail      its input is there but unusable, or the API rejected it
    Skipped   the step was not selected, OR its value was not provided, OR an
              earlier step of that row did not pass so it was never attempted

'Status' is:
    Pass      every step that was asked for passed
    Partial   Farmer, Asset and Validate passed, but an optional step did not
              run or failed - the row exists, it only needs finishing
    Fail      Farmer, Asset or Validate did not pass
"""

import concurrent.futures
import json
import threading
from datetime import date, datetime, timedelta

import requests

# ===========================================================================
# TENANT PAYLOAD CONFIG  -  the ONLY part a tenant variant changes
# ---------------------------------------------------------------------------
# A new tenant is a copy of this file with just this block rewritten: its
# columns, its value checks and the bodies it sends to the farmer and asset
# APIs. Everything under 'COMMON FLOW' is byte-identical in every variant
# (a regression test compares the files) - never edit it for one tenant.
# ===========================================================================

TENANT = "Default"

COLUMN_FARMER_NAME = "Farmer Name"
COLUMN_FARMER_CODE = "Farmer Code"
COLUMN_PHONE = "Phone Number"
COLUMN_USER_ID = "AssignedTo User ID"
COLUMN_FARMER_ADDRESS = "Farmer Address"
COLUMN_ASSET_NAME = "Asset Name"
COLUMN_SOIL_TYPE = "Soil Type"
COLUMN_IRRIGATION_TYPE = "Irrigation Type"
COLUMN_DECLARED_AREA = "Declared Area"
COLUMN_ASSET_ADDRESS = "Asset Address"

# This tenant's farmer + asset columns, in sheet order. The common flow adds
# 'Project ID' and the optional-step columns after them.
# mandatory False = the row still runs with the cell empty.
SHEET_COLUMNS = [
    {"name": COLUMN_FARMER_NAME, "mandatory": True},
    {"name": COLUMN_FARMER_CODE, "mandatory": True},
    {"name": COLUMN_PHONE, "mandatory": True},
    {"name": COLUMN_USER_ID, "mandatory": True},
    {"name": COLUMN_FARMER_ADDRESS, "mandatory": False},
    {"name": COLUMN_ASSET_NAME, "mandatory": True},
    {"name": COLUMN_SOIL_TYPE, "mandatory": True},
    {"name": COLUMN_IRRIGATION_TYPE, "mandatory": True},
    {"name": COLUMN_DECLARED_AREA, "mandatory": True},
    {"name": COLUMN_ASSET_ADDRESS, "mandatory": False},
]

# Rows with the same value in these columns create ONE farmer and share it.
FARMER_KEY_COLUMNS = [COLUMN_FARMER_CODE]

# The farmer columns, in the order they appear in the sheet. A row whose farmer
# columns are ALL empty is a CONTINUATION of the row above it: another asset for
# the same farmer. The common flow copies these values down, so the farmer is
# created once and every row of that farmer reuses its id.
FARMER_COLUMNS = [COLUMN_FARMER_NAME, COLUMN_FARMER_CODE, COLUMN_PHONE,
                  COLUMN_USER_ID, COLUMN_FARMER_ADDRESS]

# Extra attributes this tenant adds to the optional steps' payloads.
AREA_AUDIT_EXTRAS = {}
CROPPABLE_AREA_EXTRAS = {}


def farmer_problems(row):
    """
    Value checks for this tenant's FARMER columns; a missing mandatory column is
    already reported by the common flow. Returns a list of messages.
    These stop the Add Farmer step - and with it the whole row.
    """
    problems = []

    if text(row.get(COLUMN_PHONE)) and split_phone(row.get(COLUMN_PHONE)) is None:
        problems.append("%s must look like '91 9876543210' (country code, space, number)"
                        % COLUMN_PHONE)

    if text(row.get(COLUMN_USER_ID)) and as_id(row.get(COLUMN_USER_ID)) is None:
        problems.append("%s must be a number" % COLUMN_USER_ID)

    return problems


def asset_problems(row):
    """
    Value checks for this tenant's ASSET columns. These stop the Add Asset step
    (and so everything after it), but the farmer is still created.
    """
    problems = []

    if text(row.get(COLUMN_DECLARED_AREA)):
        try:
            float(text(row.get(COLUMN_DECLARED_AREA)))
        except ValueError:
            problems.append("%s must be a number" % COLUMN_DECLARED_AREA)

    return problems


def build_farmer_payload(client, row):
    """Body of POST /services/farm/api/farmers. Returns (payload, error)."""
    user_id = as_id(row.get(COLUMN_USER_ID))
    country_code, mobile = split_phone(row.get(COLUMN_PHONE))
    payload = {
        "data": {"mobileNumber": mobile, "countryCode": country_code},
        "firstName": text(row.get(COLUMN_FARMER_NAME)),
        "farmerCode": text(row.get(COLUMN_FARMER_CODE)),
        # Only the id: a name sent here is stored as given, so a made-up one
        # (the old "User_<id>") showed up on the farmer instead of the real
        # user's name. The platform fills the name in from the id.
        "assignedTo": [{"id": user_id}],
        "address": address_payload(row.get(COLUMN_FARMER_ADDRESS)),
    }
    return payload, None


def build_asset_payload(client, row, farmer_id):
    """Body of POST /services/farm/api/assets. Returns (payload, error)."""
    soil_name = text(row.get(COLUMN_SOIL_TYPE))
    soil_id = client.soil_type_id(soil_name)
    if not soil_id:
        return None, "%s '%s' not found in this environment." % (COLUMN_SOIL_TYPE, soil_name)

    irrigation_name = text(row.get(COLUMN_IRRIGATION_TYPE))
    irrigation_id = client.irrigation_type_id(irrigation_name)
    if not irrigation_id:
        return None, "%s '%s' not found in this environment." % (COLUMN_IRRIGATION_TYPE, irrigation_name)

    payload = {
        "declaredArea": {"count": float(text(row.get(COLUMN_DECLARED_AREA)))},
        "name": text(row.get(COLUMN_ASSET_NAME)),
        "ownerId": farmer_id,
        "soilType": {"id": soil_id},
        "irrigationType": {"id": irrigation_id},
        "address": address_payload(row.get(COLUMN_ASSET_ADDRESS)),
        "data": {},
    }
    return payload, None


# ===========================================================================
# COMMON FLOW  -  identical in every tenant variant (do not edit per tenant)
# ===========================================================================

COLUMN_PROJECT_ID = "Project ID"
COLUMN_COORDINATES = "Coordinates"
COLUMN_VARIETY = "Variety ID"
COLUMN_DOS = "Date of Sowing (YYYY-MM-DD)"

STATUS_COLUMNS = ["Farmer Status", "Asset Status", "Validate Status",
                  "Area Audit Status", "Crop Status", "DOS Status"]

# Steps 4 and 5 are OPTIONAL and OFF unless the page asks for them
# (env_config['optionalSteps'], e.g. ["areaAudit"]). A step that is off is not
# run, its status reads 'Skipped', and ITS COLUMNS ARE NOT MANDATORY - so a
# sheet exported without them imports and runs cleanly.
# Steps 1-3 (farmer, asset, assign+validate) always run.
#
# A step is made of STAGES: one input, one status column, judged on its own so
# a blank cell stops that stage and nothing else. 'Add Crop / DOS' is ONE API
# call but TWO stages, because the sheet has two inputs and the download has
# two results.
OPTIONAL_STEPS = [
    {"key": "areaAudit", "label": "Area Audit",
     "stages": [{"key": "areaAudit", "label": "Area Audit",
                 "status": "Area Audit Status", "columns": [COLUMN_COORDINATES]}]},
    {"key": "cropDos", "label": "Add Crop / DOS",
     "stages": [{"key": "crop", "label": "Crop",
                 "status": "Crop Status", "columns": [COLUMN_VARIETY]},
                {"key": "dos", "label": "Date of Sowing",
                 "status": "DOS Status", "columns": [COLUMN_DOS]}]},
]
for _step in OPTIONAL_STEPS:
    _step["columns"] = [c for stage in _step["stages"] for c in stage["columns"]]
    _step["statuses"] = [stage["status"] for stage in _step["stages"]]
    for _stage in _step["stages"]:
        _stage["step"] = _step["key"]

OPTIONAL_STEP_COLUMNS = [c for step in OPTIONAL_STEPS for c in step["columns"]]
OPTIONAL_STAGES = [stage for step in OPTIONAL_STEPS for stage in step["stages"]]
CROP_DOS_STAGES = [stage for stage in OPTIONAL_STAGES if stage["step"] == "cropDos"]

# The sheet: this tenant's columns, then the project, then the optional steps'.
INPUT_COLUMNS = ([c["name"] for c in SHEET_COLUMNS]
                 + [COLUMN_PROJECT_ID] + OPTIONAL_STEP_COLUMNS)
# Mandatory when every optional step is selected; mandatory_columns() below
# drops the columns of the steps that are not running.
# 'Mandatory' here is about the COLUMN being in the sheet, which the page still
# enforces on upload. A blank CELL does not fail the whole row any more: it
# stops its own step only (see row_problems).
MANDATORY_COLUMNS = ([c["name"] for c in SHEET_COLUMNS if c.get("mandatory", True)]
                     + [COLUMN_PROJECT_ID] + OPTIONAL_STEP_COLUMNS)

# Which mandatory columns belong to which of the three steps that always run:
# this tenant's FARMER_COLUMNS are the farmer's, everything else is the asset's.
MANDATORY_FARMER_COLUMNS = [c["name"] for c in SHEET_COLUMNS
                            if c.get("mandatory", True) and c["name"] in FARMER_COLUMNS]
MANDATORY_ASSET_COLUMNS = [c["name"] for c in SHEET_COLUMNS
                           if c.get("mandatory", True) and c["name"] not in FARMER_COLUMNS]


def enabled_steps(env_config):
    """env_config['optionalSteps'] -> the set of step keys to run. Default: none."""
    raw = (env_config or {}).get("optionalSteps")
    if raw is None:
        raw = (env_config or {}).get("enabledSteps")
    if raw is None:
        return set()
    if isinstance(raw, dict):
        chosen = [key for key, on in raw.items() if on]
    elif isinstance(raw, str):
        chosen = [part.strip() for part in raw.split(",")]
    else:
        chosen = [str(part).strip() for part in raw]
    known = set(step["key"] for step in OPTIONAL_STEPS)
    return set(key for key in chosen if key in known)


def mandatory_columns(steps):
    """Mandatory columns for this run: an unselected step's columns are not required."""
    not_needed = set(c for step in OPTIONAL_STEPS if step["key"] not in steps
                     for c in step["columns"])
    return [c for c in MANDATORY_COLUMNS if c not in not_needed]

RESULT_COLUMNS = (["Farmer ID", "Asset ID", "CA ID", "Audited Area"]
                  + STATUS_COLUMNS + ["Status", "Response"])

SOIL_TYPE_ENDPOINT = "/services/farm/api/soil-types"
IRRIGATION_TYPE_ENDPOINT = "/services/master/api/irrigation-types"

TIMEOUT = 60

_print_lock = threading.Lock()


def log(message):
    with _print_lock:
        print(message, flush=True)


def text(value):
    """Excel cell -> trimmed string ('' for blanks, '5.0' -> '5')."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def numeric_id(value):
    """as_id, but only when the value really is a number. None otherwise.

    as_id passes a non-numeric value through unchanged (some ids are codes), so
    a column that MUST be numeric - the variety id - is read through this.
    """
    found = as_id(value)
    return found if isinstance(found, int) else None


def as_id(value):
    """'5982501.0' -> 5982501 (int) so payloads carry numbers, not strings."""
    raw = text(value)
    if not raw:
        return None
    try:
        return int(float(raw))
    except (TypeError, ValueError):
        return raw


def api_error(response):
    """Readable message out of an API error response."""
    try:
        body = response.json()
    except Exception:
        return "HTTP %s: %s" % (response.status_code, (response.text or "")[:300])
    if isinstance(body, dict):
        detail = (
            (body.get("error") or {}).get("errorKey") if isinstance(body.get("error"), dict) else None
        ) or body.get("message") or body.get("title") or body.get("detail") or body.get("error")
        if detail:
            return "HTTP %s: %s" % (response.status_code, detail)
    return "HTTP %s: %s" % (response.status_code, json.dumps(body)[:300])


def address_payload(value):
    """
    Plain-text address. No geocoding: the text goes in as formattedAddress and
    nothing else. Blank address -> no address object at all.
    """
    raw = text(value)
    if not raw:
        return None
    return {"formattedAddress": raw}


def excel_serial_to_date(value):
    """An Excel date cell arrives as a serial number (days since 1899-12-30).

    The page reads the workbook raw, so a cell the user typed as 2026-12-01 and
    Excel reformatted to '01-12-26' comes through as 46357, not as text. Only
    1900-01-01 .. 9999-12-31 are accepted, so a plain number is never mistaken
    for a date.
    """
    try:
        serial = float(value)
    except (TypeError, ValueError):
        return None
    if serial < 1 or serial > 2958465:
        return None
    return datetime(1899, 12, 30) + timedelta(days=int(serial))


def parse_sowing_date(value):
    """'2026-01-31', a date cell or an Excel serial -> '2026-01-31T00:00:00.000+0000'.

    None when the value cannot be read as a date.
    """
    if value is None or text(value) == "":
        return None
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%dT00:00:00.000+0000")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%dT00:00:00.000+0000")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        serial = excel_serial_to_date(value)
        return serial.strftime("%Y-%m-%dT00:00:00.000+0000") if serial else None
    raw = text(value)
    if raw.replace(".", "", 1).isdigit():
        serial = excel_serial_to_date(raw)
        if serial:
            return serial.strftime("%Y-%m-%dT00:00:00.000+0000")
    if "T00:00:00.000+0000" in raw:
        return raw
    if len(raw) >= 10 and raw[4] in ("-", "/") and raw[7] in ("-", "/"):
        prefix = raw[:10].replace("/", "-")
        try:
            datetime.strptime(prefix, "%Y-%m-%d")
        except ValueError:
            return None
        return "%sT00:00:00.000+0000" % prefix
    # Day-first first: that is how Excel reformats a date in this team's locale
    # ('2026-12-01' is shown and exported as '01-12-26').
    for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%d-%m-%y", "%d/%m/%y", "%m/%d/%Y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%Y-%m-%dT00:00:00.000+0000")
        except ValueError:
            continue
    return None


def split_phone(raw):
    """'91 9876543210' or '91-9876543210' -> ('+91', '9876543210'); None when invalid."""
    value = text(raw).lstrip("+")
    parts = value.split(" ") if " " in value else (value.split("-") if "-" in value else [])
    if len(parts) != 2 or not parts[0].isdigit() or not parts[1].isdigit():
        return None
    return "+" + parts[0], parts[1]


def parse_space_separated_ring(raw):
    """
    "[[lon,lat lon,lat ...]]" -> [[lon, lat], ...]. None when it is not that.

    Several tenants export a boundary as ONE ring whose points are separated by
    spaces and whose lon/lat are separated by a comma. That is not JSON (there
    are no commas between the points), so it reaches here after json.loads has
    failed. Brackets are optional and any number of them is accepted.
    """
    body = raw.strip().strip("[]").strip()
    if not body:
        return None
    ring = []
    for token in body.replace(",,", ",").split():
        parts = token.strip().strip(",").split(",")
        if len(parts) != 2:
            return None
        try:
            lon, lat = float(parts[0]), float(parts[1])
        except ValueError:
            return None
        ring.append([lon, lat])
    if len(ring) < 3:
        return None
    if ring[0] != ring[-1]:
        ring.append(list(ring[0]))      # close the ring
    return ring


def parse_coordinates(value):
    """
    Coordinates cell -> the FeatureCollection the geo API expects.
    Returns (payload, error_message); one of the two is always None.
    """
    raw = text(value)
    if not raw:
        return None, "%s is missing" % COLUMN_COORDINATES
    try:
        parsed = json.loads(raw)
    except ValueError:
        # Not JSON: it may be a space-separated ring, "[[lon,lat lon,lat ...]]".
        ring = parse_space_separated_ring(raw)
        if ring is None:
            return None, ("%s is not valid JSON, and not a space-separated ring "
                          "like [[lon,lat lon,lat ...]]" % COLUMN_COORDINATES)
        parsed = [[ring]]

    if isinstance(parsed, dict):
        if "type" not in parsed:
            return None, "%s JSON object has no 'type' (expected a GeoJSON FeatureCollection)" % COLUMN_COORDINATES
        return parsed, None

    coords = parsed
    if not coords:
        return None, "%s is empty" % COLUMN_COORDINATES
    try:
        if (isinstance(coords, list) and isinstance(coords[0], list)
                and isinstance(coords[0][0], list)
                and isinstance(coords[0][0][0], (int, float))):
            coords = [coords]  # Polygon -> MultiPolygon
        elif not (isinstance(coords, list) and isinstance(coords[0], list)
                  and isinstance(coords[0][0], list)):
            return None, ("%s must be a polygon like [[[lon,lat],[lon,lat],...]] "
                          "or a GeoJSON FeatureCollection" % COLUMN_COORDINATES)
    except (IndexError, TypeError):
        return None, "%s has an unexpected shape" % COLUMN_COORDINATES

    return {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {},
            "geometry": {"coordinates": coords, "type": "MultiPolygon"},
        }],
    }, None


def in_parallel(func, items, workers):
    """Runs func over items, results in input order."""
    if not items:
        return []
    if workers <= 1 or len(items) == 1:
        return [func(item) for item in items]
    results = [None] * len(items)
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(func, item): i for i, item in enumerate(items)}
        for future in concurrent.futures.as_completed(futures):
            index = futures[future]
            try:
                results[index] = future.result()
            except Exception as exc:  # a step must never kill the whole run
                results[index] = ("Fail", "Unexpected error: %s" % exc)
    return results


# ---------------------------------------------------------------------------
# Tenant payload application
# ---------------------------------------------------------------------------

def tenant_extras(payload, extras):
    """Adds this tenant's extra attributes to an optional step's payload."""
    for key, value in (extras or {}).items():
        payload[key] = value
    return payload


# ---------------------------------------------------------------------------
# Row validation - a row is never half-created because of a blank cell
# ---------------------------------------------------------------------------

def row_problems(row, steps=None):
    """
    What is wrong with this row, STEP BY STEP: {stage key: [messages]}.
    A stage missing from the result is clear.

    Every stage is judged on its own, so one blank cell stops that stage and
    nothing else. A stage with problems is NEVER ATTEMPTED: no API call is made
    for it, because its input is mandatory for that call.

    'steps' is the set of optional steps being run; a step that is not running
    is not checked at all. None = every step.
    """
    steps = set(s["key"] for s in OPTIONAL_STEPS) if steps is None else set(steps)
    found = {}

    def add(stage, message):
        found.setdefault(stage, []).append(message)

    for column in MANDATORY_FARMER_COLUMNS:
        if not text(row.get(column)):
            add("farmer", "%s is missing" % column)
    for message in farmer_problems(row):
        add("farmer", message)

    for column in MANDATORY_ASSET_COLUMNS:
        if not text(row.get(column)):
            add("asset", "%s is missing" % column)
    for message in asset_problems(row):
        add("asset", message)

    if not text(row.get(COLUMN_PROJECT_ID)):
        add("validate", "%s is missing" % COLUMN_PROJECT_ID)

    if "areaAudit" in steps:
        if not text(row.get(COLUMN_COORDINATES)):
            add("areaAudit", "%s not provided" % COLUMN_COORDINATES)
        else:
            _, error = parse_coordinates(row.get(COLUMN_COORDINATES))
            if error:
                add("areaAudit", error)

    if "cropDos" in steps:
        if not text(row.get(COLUMN_VARIETY)):
            add("crop", "%s not provided" % COLUMN_VARIETY)
        elif not numeric_id(row.get(COLUMN_VARIETY)):
            add("crop", "%s must be the numeric variety id" % COLUMN_VARIETY)
        if not text(row.get(COLUMN_DOS)):
            add("dos", "%s not provided" % COLUMN_DOS)
        elif not parse_sowing_date(row.get(COLUMN_DOS)):
            add("dos", "%s is not a usable date - use YYYY-MM-DD" % COLUMN_DOS)

    return found


def flatten_problems(found):
    """row_problems' dict as one list of messages, in step order."""
    order = ["farmer", "asset", "validate"] + [s["key"] for s in OPTIONAL_STAGES]
    return [message for stage in order for message in found.get(stage, [])]


def validate_row(row, steps=None):
    """Every problem with this row, in step order; empty list = complete."""
    return flatten_problems(row_problems(row, steps))


def stage_supplied(row, stage):
    """
    True when the row HAS something in this stage's columns, so a problem with
    it is unusable data (Fail) rather than a value that was never provided
    (Skipped).
    """
    return any(text(row.get(column)) for column in stage["columns"])


# ---------------------------------------------------------------------------
# API client - base url, token and the cached lookups
# ---------------------------------------------------------------------------

class Client(object):
    def __init__(self, base_url, token):
        self.base_url = str(base_url).rstrip("/")
        self.token = token
        self.session = requests.Session()
        self._lock = threading.Lock()
        self._soil_types = None
        self._irrigation_types = None
        self._audit_setup = None

    def _headers(self, json_body=True):
        headers = {"Authorization": "Bearer %s" % self.token}
        if json_body:
            headers["Content-Type"] = "application/json"
        return headers

    def get(self, path, **kwargs):
        return self.session.get(self.base_url + path, headers=self._headers(False),
                                timeout=TIMEOUT, **kwargs)

    def post_json(self, path, payload):
        return self.session.post(self.base_url + path, headers=self._headers(),
                                 json=payload, timeout=TIMEOUT)

    def put_json(self, path, payload):
        return self.session.put(self.base_url + path, headers=self._headers(),
                                json=payload, timeout=TIMEOUT)

    def post_dto(self, path, payload):
        """Multipart 'dto' upload - how farmer and asset creation expect the body."""
        files = {"dto": (None, json.dumps(payload), "application/json")}
        return self.session.post(self.base_url + path, headers=self._headers(False),
                                 files=files, timeout=TIMEOUT)

    def _fetch_list(self, endpoint, label):
        try:
            resp = self.get(endpoint)
            resp.raise_for_status()
            data = resp.json()
        except Exception as exc:
            log("[LOOKUP] Failed to fetch %s: %s" % (label, exc))
            return []
        if isinstance(data, list):
            items = data
        elif isinstance(data, dict):
            items = data.get("data") or data.get("items") or data.get("results") or []
        else:
            items = []
        log("[LOOKUP] %s: %d entries" % (label, len(items)))
        return items

    def soil_type_id(self, name):
        with self._lock:
            if self._soil_types is None:
                self._soil_types = self._fetch_list(SOIL_TYPE_ENDPOINT, "soil types")
        return _match_by_name(self._soil_types, name)

    def irrigation_type_id(self, name):
        with self._lock:
            if self._irrigation_types is None:
                self._irrigation_types = self._fetch_list(IRRIGATION_TYPE_ENDPOINT, "irrigation types")
        return _match_by_name(self._irrigation_types, name)

    def audit_setup(self):
        """Company area unit + the Acre -> that unit conversion factor (V1 logic)."""
        with self._lock:
            if self._audit_setup is not None:
                return self._audit_setup

        user_res = self.get("/services/user/api/users/user-info")
        if user_res.status_code != 200:
            raise RuntimeError("user-info failed: %s" % api_error(user_res))
        company_id = user_res.json().get("companyId")
        if not company_id:
            raise RuntimeError("companyId not found in user-info response.")

        comp_res = self.get("/services/farm/api/companies/%s" % company_id)
        if comp_res.status_code != 200:
            raise RuntimeError("company %s lookup failed: %s" % (company_id, api_error(comp_res)))
        comp_unit = ((comp_res.json().get("data") or {}).get("preferences") or {}).get("areaUnits")
        if not comp_unit:
            raise RuntimeError("areaUnits preference not found for company %s." % company_id)
        comp_unit = comp_unit.strip().lower()

        unit_res = self.get("/services/farm/api/unit-conversions/unit-master?unitType=Area")
        if unit_res.status_code != 200:
            raise RuntimeError("unit-master failed: %s" % api_error(unit_res))
        unit_data = unit_res.json()
        masters = unit_data.get("unit-master", []) or []
        conversions = unit_data.get("unit-conversion", []) or []

        def is_area(unit):
            return str(unit.get("unitType", "")).strip().lower() == "area"

        source = next((u for u in masters if is_area(u)
                       and str(u.get("name", "")).strip().lower() == "acre"), None)
        if not source:
            raise RuntimeError("Source unit 'Acre' of type 'Area' not found in unit-master.")

        target = next((u for u in masters if is_area(u) and comp_unit in (
            str(u.get("name", "")).strip().lower(),
            str(u.get("unitSymbol", "")).strip().lower(),
            str(u.get("unitShortCode", "")).strip().lower(),
            str(u.get("unitCode", "")).strip().lower(),
        )), None)
        if not target:
            raise RuntimeError("Company unit '%s' of type 'Area' not found in unit-master." % comp_unit)

        entry = next((c for c in conversions
                      if c.get("fromUnitId") == source.get("id")
                      and c.get("toUnitId") == target.get("id")
                      and str(c.get("unitType", "")).strip().lower() == "area"), None)
        if not entry:
            raise RuntimeError("No Acre -> %s area conversion found in unit-conversion." % comp_unit)

        setup = {"companyId": company_id, "unit": comp_unit,
                 "factor": float(entry.get("conversionFactor"))}
        log("[AUDIT] Company area unit: %s (Acre x %s)" % (setup["unit"], setup["factor"]))
        with self._lock:
            self._audit_setup = setup
        return setup


def _match_by_name(items, name):
    """Case-insensitive name -> id out of a master list."""
    wanted = str(name).strip().lower()
    for item in items or []:
        if isinstance(item, dict) and str(item.get("name", "")).strip().lower() == wanted:
            return item.get("id")
    return None


# ---------------------------------------------------------------------------
# Steps - each returns (status, message) and fills ids on the row
# ---------------------------------------------------------------------------

def step_farmer(client, row):
    """POST /services/farm/api/farmers (payload from the tenant block). Sets row['Farmer ID']."""
    payload, error = build_farmer_payload(client, row)
    if error:
        return "Fail", error

    try:
        resp = client.post_dto("/services/farm/api/farmers", payload)
    except requests.RequestException as exc:
        return "Fail", "Request failed: %s" % exc
    if not resp.ok:
        return "Fail", "Failed to create farmer: %s" % api_error(resp)

    farmer_id = (resp.json() or {}).get("id")
    if not farmer_id:
        return "Fail", "Farmer created but no id in the response."
    row["Farmer ID"] = farmer_id
    log("[FARMER] %s -> ID %s" % (farmer_identity(row), farmer_id))
    return "Pass", "Farmer created"


def step_asset(client, row):
    """POST /services/farm/api/assets (payload from the tenant block). Sets row['Asset ID']."""
    farmer_id = as_id(row.get("Farmer ID"))
    if not farmer_id:
        return "Fail", "Farmer ID is missing."

    payload, error = build_asset_payload(client, row, farmer_id)
    if error:
        return "Fail", error

    try:
        resp = client.post_dto("/services/farm/api/assets", payload)
    except requests.RequestException as exc:
        return "Fail", "Request failed: %s" % exc
    if not resp.ok:
        return "Fail", "Failed to create asset: %s" % api_error(resp)

    asset_id = (resp.json() or {}).get("id")
    if not asset_id:
        return "Fail", "Asset created but no id in the response."
    row["Asset ID"] = asset_id
    log("[ASSET] %s -> ID %s (farmer %s)"
        % (text(row.get(COLUMN_ASSET_NAME)), asset_id, farmer_id))
    return "Pass", "Asset created"


def step_validate(client, row):
    """Assign the asset to the project and self-validate it. Sets row['CA ID']."""
    asset_id = as_id(row.get("Asset ID"))
    project_id = as_id(row.get(COLUMN_PROJECT_ID))
    if not asset_id:
        return "Fail", "Asset ID is missing."

    try:
        assign = client.post_json(
            "/services/farm/api/projects/%s/probable-assets" % project_id, [asset_id])
    except requests.RequestException as exc:
        return "Fail", "Assign request failed: %s" % exc
    if not assign.ok:
        return "Fail", "Assign failed: %s" % api_error(assign)

    result = assign.json() or {}
    if result.get("recordsCompleted") != 1:
        return "Fail", "Assign failed: %s" % (result.get("error") or "unknown error")
    project_asset_ids = result.get("projectAssetIds") or []
    if not project_asset_ids:
        return "Fail", "Assign succeeded but no projectAssetIds were returned."

    try:
        validate = client.post_json(
            "/services/farm/api/projects/%s/self-validate-project-assets?cloneFlag=false" % project_id,
            [project_asset_ids[0]])
    except requests.RequestException as exc:
        return "Fail", "Validate request failed: %s" % exc
    if not validate.ok:
        return "Fail", "Validate failed: %s" % api_error(validate)

    result = validate.json() or {}
    if result.get("recordsCompleted") != 1:
        return "Fail", "Validate failed: %s" % (result.get("error") or "unknown error")
    ca_ids = result.get("croppableAreaIds") or []
    if not ca_ids:
        return "Fail", "Validate succeeded but no croppableAreaIds were returned."

    row["CA ID"] = ca_ids[0]
    log("[VALIDATE] asset %s -> CA %s" % (asset_id, ca_ids[0]))
    return "Pass", "Asset validated"


def step_area_audit(client, row):
    """
    Area Audit (V1 logic) on the CA, polygon from the sheet.
    The geo API returns the area in acres; it is converted with the company's
    area unit factor before the audit is written.
    """
    ca_id = as_id(row.get("CA ID"))
    if not ca_id:
        return "Fail", "CA ID is missing."

    geo_payload, error = parse_coordinates(row.get(COLUMN_COORDINATES))
    if error:
        return "Fail", error

    try:
        setup = client.audit_setup()
    except Exception as exc:
        return "Fail", str(exc)

    try:
        geo_resp = client.post_json("/services/utilservice/api/geojson/area", geo_payload)
    except requests.RequestException as exc:
        return "Fail", "Geo API request failed: %s" % exc
    if geo_resp.status_code != 200:
        return "Fail", "Geo API failed: %s" % api_error(geo_resp)

    geo_data = geo_resp.json() or {}
    try:
        audited_raw = float(geo_data.get("auditedArea", 0))
    except (TypeError, ValueError):
        return "Fail", "Geo API returned no usable auditedArea."
    latitude = geo_data.get("latitude")
    longitude = geo_data.get("longitude")
    final_area = audited_raw * setup["factor"]

    payload = {
        "id": int(ca_id),
        "cropAudited": True,
        "latitude": latitude,
        "longitude": longitude,
        "auditedArea": {"count": final_area},
        "usableArea": {"count": final_area},
        "areaAudit": tenant_extras({
            "geoInfo": geo_payload,
            "latitude": latitude,
            "longitude": longitude,
            "channel": "mobile",
        }, AREA_AUDIT_EXTRAS),
    }
    try:
        audit = client.put_json("/services/farm/api/croppable-areas/area-audit", payload)
    except requests.RequestException as exc:
        return "Fail", "Area audit request failed: %s" % exc
    if not audit.ok:
        return "Fail", "Area audit failed: %s" % api_error(audit)

    row["Audited Area"] = round(final_area, 4)
    log("[AUDIT] CA %s -> %.4f %s" % (ca_id, final_area, setup["unit"]))
    try:
        return "Pass", (audit.json() or {}).get("message") or "Area audited"
    except ValueError:
        return "Pass", "Area audited"


def step_crop_dos(client, row):
    """
    Adds Variety and/or Date of Sowing to the CA.
    Reads the CA, sets varietyId / sowingDate and carries the area counts
    forward so the area audit written in the previous step is not wiped.

    ONE call carries whichever halves the row supplies: row['_crop_dos_wanted']
    holds them ('crop', 'dos'). The half that was not provided is left alone on
    the CA, and its own status column says it was not set.
    """
    wanted = row.get("_crop_dos_wanted") or []
    ca_id = as_id(row.get("CA ID"))
    if not ca_id:
        return "Fail", "CA ID is missing."

    variety_id = numeric_id(row.get(COLUMN_VARIETY)) if "crop" in wanted else None
    if "crop" in wanted and not variety_id:
        return "Fail", "%s must be the numeric variety id." % COLUMN_VARIETY

    sowing_date = parse_sowing_date(row.get(COLUMN_DOS)) if "dos" in wanted else None
    if "dos" in wanted and not sowing_date:
        return "Fail", "%s is not a usable date - use YYYY-MM-DD." % COLUMN_DOS

    try:
        get_resp = client.get("/services/farm/api/croppable-areas/%s" % int(ca_id))
    except requests.RequestException as exc:
        return "Fail", "CA fetch request failed: %s" % exc
    if not get_resp.ok:
        return "Fail", "Failed to fetch CA details: %s" % api_error(get_resp)
    ca_data = get_resp.json() or {}

    if variety_id:
        ca_data["varietyId"] = variety_id
    if sowing_date:
        ca_data["sowingDate"] = sowing_date

    # Keep the area figures the CA already has - leaving them out of this PUT
    # erases the area audit written in the previous step.
    ca_data["usableAreaCount"] = (ca_data.get("usableArea") or {}).get("count")
    ca_data["declaredAreaCount"] = (ca_data.get("declaredArea") or {}).get("count")
    ca_data["auditedAreaCount"] = (ca_data.get("auditedArea") or {}).get("count", "")
    if "caLinkFarmers" not in ca_data:
        ca_data["caLinkFarmers"] = []
    tenant_extras(ca_data, CROPPABLE_AREA_EXTRAS)

    try:
        put_resp = client.put_json("/services/farm/api/croppable-areas", ca_data)
    except requests.RequestException as exc:
        return "Fail", "CA update request failed: %s" % exc
    if not put_resp.ok:
        return "Fail", "Failed to update CA: %s" % api_error(put_resp)

    log("[CROP/DOS] CA %s updated (variety=%s, dos=%s)" % (ca_id, variety_id, sowing_date))
    done = [label for label, value in (("Crop", variety_id),
                                       ("Date of Sowing", sowing_date)) if value]
    return "Pass", "%s updated" % " and ".join(done)


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------

def farmer_key(row):
    """Rows repeating this tenant's FARMER_KEY_COLUMNS share one farmer."""
    return "|".join(text(row.get(c)).lower() for c in FARMER_KEY_COLUMNS)


def farmer_identity(row):
    """How a farmer is named in the log."""
    return " / ".join(text(row.get(c)) for c in FARMER_KEY_COLUMNS) or "farmer"


def note(row, message):
    if message:
        row.setdefault("_messages", []).append(message)


def _ready(rows, previous_status, own_status):
    """
    Rows whose previous step passed; the rest are marked Skipped.
    A row whose own status is already set was decided before any API call (its
    input is missing or unusable) and is left exactly as it is.
    No message is added for a skip - the step's own status column says it, and
    the failure that caused it is already in Response.
    """
    todo = []
    for row in rows:
        if row.get(own_status):
            continue
        if row.get(previous_status) == "Pass":
            todo.append(row)
        else:
            row[own_status] = "Skipped"
    return todo


def carry_farmer_details_down(rows):
    """
    A row whose farmer columns are ALL empty belongs to the farmer of the row
    above it - another asset for the same farmer. Its farmer values are copied
    down here, in sheet order, BEFORE validation, so:
      * the row is not failed for missing mandatory farmer columns, and
      * it ends up with the same farmer key as its parent row, so the farmer is
        created ONCE and every row of that farmer reuses that id.

    A row with SOME farmer columns filled is not a continuation: it is an
    ordinary row and a missing mandatory column is still reported, as always.

    Returns the number of rows that took their farmer from the row above.
    Rows must arrive in sheet order; the page keeps a farmer's rows in one
    batch (registry 'groupByColumn' + 'groupByFillDown') so a continuation row
    is never split away from the row it belongs to.
    """
    carried = 0
    previous = None
    for row in rows:
        if any(text(row.get(column)) for column in FARMER_COLUMNS):
            previous = dict((column, row.get(column)) for column in FARMER_COLUMNS)
            continue
        if previous is None:
            # Nothing above to copy: validation reports the missing columns.
            continue
        for column in FARMER_COLUMNS:
            row[column] = previous[column]
        row["_farmer_from_row_above"] = True
        carried += 1
    return carried


def run_flow(client, rows, workers, steps=None):
    """
    Checks every row step by step, then runs the steps, step by step.
    'steps' is the set of OPTIONAL step keys to run (default: none, so only
    farmer -> asset -> assign & validate). An unselected step never runs, its
    status column reads 'Skipped' and its columns are not required.

    A row is no longer all-or-nothing: a step whose input is missing or
    unusable is settled before any API call and the OTHER steps still run, so
    a sheet of thousands of CS rows creates everything it can and names, per
    step, what it could not.
    """
    steps = set() if steps is None else set(steps)
    skipped_steps = [s for s in OPTIONAL_STEPS if s["key"] not in steps]
    log("[STEPS] tenant '%s': Farmer, Asset, Assign & Validate%s"
        % (TENANT, ''.join(', ' + s["label"] for s in OPTIONAL_STEPS if s["key"] in steps)))
    if skipped_steps:
        log("[STEPS] not selected (skipped): %s"
            % ', '.join(s["label"] for s in skipped_steps))

    carried = carry_farmer_details_down(rows)
    if carried:
        log("[FARMER] %d row(s) take their farmer from the row above "
            "(farmer columns left empty)" % carried)

    # Every step a row cannot run is settled HERE, before a single API call.
    # The steps it CAN run are untouched: one blank cell no longer throws the
    # whole row away.
    for row in rows:
        row["_messages"] = []
        problems = row_problems(row, steps)
        row["_problems"] = problems
        for column in STATUS_COLUMNS:
            row[column] = ""
        row["Farmer ID"] = ""
        row["Asset ID"] = ""
        row["CA ID"] = ""
        row["Audited Area"] = ""

        # Farmer, asset and project are the row itself: missing means Fail.
        for key, label, status in (("farmer", "Farmer", "Farmer Status"),
                                   ("asset", "Asset", "Asset Status"),
                                   ("validate", "Validate", "Validate Status")):
            if problems.get(key):
                row[status] = "Fail"
                note(row, "%s: %s" % (label, "; ".join(problems[key])))

        # An optional step is Skipped when its value was simply not provided,
        # and Fail when a value IS there but cannot be used.
        for stage in OPTIONAL_STAGES:
            if stage["step"] not in steps:
                row[stage["status"]] = "Skipped"
                continue
            messages = problems.get(stage["key"])
            if not messages:
                continue
            if stage_supplied(row, stage):
                row[stage["status"]] = "Fail"
                note(row, "%s: %s" % (stage["label"], "; ".join(messages)))
            else:
                row[stage["status"]] = "Skipped"
                note(row, "%s: not done - %s" % (stage["label"], "; ".join(messages)))

    complete = [row for row in rows if not row["_problems"]]
    partial = [row for row in rows if row["_problems"]]
    log("[CHECK] tenant '%s': %d row(s) complete, %d row(s) missing something"
        % (TENANT, len(complete), len(partial)))
    for i, row in enumerate(rows, 1):
        if row["_problems"]:
            log("  row %d (%s / %s): %s"
                % (i, farmer_identity(row) or "no farmer",
                   text(row.get(COLUMN_ASSET_NAME)) or "no asset name",
                   "; ".join(flatten_problems(row["_problems"]))))

    # ---- STEP 1: farmers (one per Farmer Code) ---------------------------
    # Rows whose own farmer input is incomplete are out; a row kept out of the
    # asset step for ITS own reason still gets its farmer here.
    groups = {}
    for row in rows:
        if not row["Farmer Status"]:
            groups.setdefault(farmer_key(row), []).append(row)
    leaders = [members[0] for members in groups.values()]
    if leaders:
        log("\n===== STEP 1: FARMER  (%d to create) =====" % len(leaders))
        for leader, (status, message) in zip(leaders, in_parallel(
                lambda r: step_farmer(client, r), leaders, workers)):
            for member in groups[farmer_key(leader)]:
                member["Farmer Status"] = status
                member["Farmer ID"] = leader.get("Farmer ID", "") if status == "Pass" else ""
                if status != "Pass":
                    note(member, "Farmer: %s" % message)

    # ---- STEP 2: assets ---------------------------------------------------
    todo = _ready(rows, "Farmer Status", "Asset Status")
    if todo:
        log("\n===== STEP 2: ASSET  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_asset(client, r), todo, workers)):
            row["Asset Status"] = status
            if status != "Pass":
                note(row, "Asset: %s" % message)

    # ---- STEP 3: assign & validate ---------------------------------------
    todo = _ready(rows, "Asset Status", "Validate Status")
    if todo:
        log("\n===== STEP 3: ASSIGN & VALIDATE  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_validate(client, r), todo, workers)):
            row["Validate Status"] = status
            if status != "Pass":
                note(row, "Validate: %s" % message)

    # ---- STEP 4: area audit (optional) ------------------------------------
    # A step that is off, or whose Coordinates are missing, is already Skipped.
    todo = _ready(rows, "Validate Status", "Area Audit Status") if "areaAudit" in steps else []
    if todo:
        log("\n===== STEP 4: AREA AUDIT  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_area_audit(client, r), todo, workers)):
            row["Area Audit Status"] = status
            if status != "Pass":
                note(row, "Area Audit: %s" % message)

    # ---- STEP 5: crop + date of sowing (optional) -------------------------
    # Two stages, ONE call: a row runs it for whichever halves are still open,
    # so a row with a variety but no date still gets its variety.
    todo = []
    if "cropDos" in steps:
        for row in rows:
            open_stages = [s for s in CROP_DOS_STAGES if not row[s["status"]]]
            if not open_stages:
                continue
            if row.get("Validate Status") != "Pass":
                for stage in open_stages:
                    row[stage["status"]] = "Skipped"
                continue
            row["_crop_dos_wanted"] = [s["key"] for s in open_stages]
            todo.append(row)
    if todo:
        log("\n===== STEP 5: CROP & DATE OF SOWING  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_crop_dos(client, r), todo, workers)):
            for stage in CROP_DOS_STAGES:
                if stage["key"] in row.get("_crop_dos_wanted", []):
                    row[stage["status"]] = status
            row.pop("_crop_dos_wanted", None)
            if status != "Pass":
                note(row, "Crop/DOS: %s" % message)

    # ---- overall verdict --------------------------------------------------
    # Farmer, asset and validate ARE the row: if one of them did not pass there
    # is nothing to finish later, so the row is a Fail. When all three passed
    # but an optional step did not run, the row exists and only needs
    # finishing: that is 'Partial', not a failure.
    # A step that was not selected is 'Skipped' and never counts.
    core = ["Farmer Status", "Asset Status", "Validate Status"]
    optional = [status for step in OPTIONAL_STEPS if step["key"] in steps
                for status in step["statuses"]]
    for row in rows:
        row.pop("_problems", None)
        core_ok = all(row.get(c) == "Pass" for c in core)
        all_ok = core_ok and all(row.get(c) == "Pass" for c in optional)
        row["Status"] = "Pass" if all_ok else ("Fail" if not core_ok else "Partial")
        messages = row.pop("_messages", [])
        row["Response"] = "; ".join(messages) if messages else (
            "Success" if all_ok else "Not completed")
    return rows


def _base_url(env_config):
    env_config = env_config or {}
    for key in ("apiBaseUrl", "apiurl", "base_url", "apiUrl"):
        value = env_config.get(key)
        if value:
            return str(value)
    return ""


def run(data, token, env_config):
    """Runner entry point: one result row per input row, in input order."""
    rows = [dict(row) for row in (data or [])]
    if not rows:
        return []

    base_url = _base_url(env_config)
    if not base_url:
        for row in rows:
            for column in STATUS_COLUMNS:
                row[column] = "Skipped"
            row["Status"] = "Fail"
            row["Response"] = "API base URL not found in environment configuration."
        return rows

    try:
        workers = int((env_config or {}).get("batchSize") or 5)
    except (TypeError, ValueError):
        workers = 5
    workers = max(1, min(workers, 10))

    steps = enabled_steps(env_config)
    log("[DEFORESTATION] tenant '%s' | %d row(s) | %s" % (TENANT, len(rows), base_url))
    return run_flow(Client(base_url, token), rows, workers, steps)
