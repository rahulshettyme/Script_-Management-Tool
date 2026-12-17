#!/usr/bin/env python3
"""
QA Data Setup - Standalone (single file, Excel in / Excel out)
==============================================================

Creates a full set of fresh QA data for every row of an Excel sheet:

    1. Add Farmer                  POST /services/farm/api/farmers
    2. Add Asset                   POST /services/farm/api/assets
    3. Assign + Validate to a      POST .../projects/{id}/probable-assets
       Project (this makes the CA) POST .../projects/{id}/self-validate-project-assets
    4. Area Audit                  PUT  .../croppable-areas/area-audit
    5. Crop (Variety) + Date       PUT  .../croppable-areas
       of Sowing on the CA

Everything is new data: no existing farmer, no existing asset, no existing CA.
Every value the five APIs need comes from the Excel sheet - there are no
dropdowns, no config block and no hidden defaults in this file.

This file is SELF-CONTAINED. It does not import, read or depend on the QA Ops
Workbench tool, on 'Converted Scripts/' or on 'master_components/'. Copy this
one file anywhere and run it.

Two deliberate differences from the in-tool "QA Data Setup (Master)" flow:
  * Address is sent as PLAIN TEXT (address.formattedAddress). There is no
    Google geocoding and no Geocoding API key anywhere in this file.
  * Area Audit uses the V1 logic, and the polygon comes from the sheet's
    Coordinates column. There is no boundary box and no generated square.

--------------------------------------------------------------------------
INSTALL
--------------------------------------------------------------------------
    pip install requests openpyxl

--------------------------------------------------------------------------
USAGE
--------------------------------------------------------------------------
  1. Make a blank input file:

        python QA_Data_Setup_Standalone.py --make-template my_data.xlsx

  2. Fill one row per asset (see the columns below), then check it:

        python QA_Data_Setup_Standalone.py --input my_data.xlsx --dry-run

     --dry-run reads the sheet and reports exactly what is missing per row,
     without calling a single API.

  3. Run it:

        python QA_Data_Setup_Standalone.py --input my_data.xlsx \
            --env QA3 --tenant <tenant> --username <user>

     The password is asked for on the prompt. You can also pass
     --password <pwd>, or skip login completely with --token <bearer token>.

  4. Results are written next to the input as <name>_results.xlsx
     (or pass --output <file>).

Other flags:
    --workers N     rows processed in parallel per step (default 5)
    --env-list      show the environments this file knows

--------------------------------------------------------------------------
INPUT COLUMNS  -  one row = one farmer+asset+CA chain
--------------------------------------------------------------------------
  Every column below must exist in the sheet. All of them are mandatory per
  row except the two addresses.

    Farmer Name                  Add Farmer
    Farmer Code                  Add Farmer
    Phone Number                 Add Farmer    format "91 9876543210"
                                               (country code, space, number)
    AssignedTo User ID           Add Farmer    numeric user id
    Farmer Address               Add Farmer    optional, free text
    Asset Name                   Add Asset
    Soil Type                    Add Asset     name exactly as in the app
    Irrigation Type              Add Asset     name exactly as in the app
    Declared Area                Add Asset     number
    Asset Address                Add Asset     optional, free text
    Project ID                   Assign+Validate
    Coordinates                  Area Audit    GeoJSON FeatureCollection, or a
                                               coordinate list, e.g.
                                               [[[77.1,12.9],[77.2,12.9],
                                                 [77.2,13.0],[77.1,13.0],
                                                 [77.1,12.9]]]
    Variety Name                 Edit CA       variety name as in the app
    Date of Sowing (YYYY-MM-DD)  Edit CA

  A row missing any mandatory value is FAILED before any API is called, and
  its Response names every missing or invalid field, e.g.
      "Missing input: Farmer Code; Project ID; Phone Number must look like
       '91 9876543210'"

  Rows that repeat the same Farmer Code create that farmer ONCE and hang every
  asset of those rows off that one farmer. Give each row a different Farmer
  Code to get one farmer per row.

--------------------------------------------------------------------------
OUTPUT COLUMNS
--------------------------------------------------------------------------
  Every input column, plus:
    Farmer ID, Asset ID, CA ID, Audited Area, Variety ID,
    Farmer Status, Asset Status, Validate Status, Area Audit Status,
    Crop/DOS Status, Status, Response

  A step status is Pass / Fail / Skipped ('Skipped' = an earlier step in that
  row failed, so this one was never attempted). 'Status' is Pass only when all
  five steps passed.

--------------------------------------------------------------------------
APIS USED  (all on the environment's base URL)
--------------------------------------------------------------------------
    POST   /services/farm/api/farmers                                (farmer)
    GET    /services/farm/api/soil-types                      (soil lookup)
    GET    /services/master/api/irrigation-types        (irrigation lookup)
    POST   /services/farm/api/assets                                  (asset)
    POST   /services/farm/api/projects/{id}/probable-assets          (assign)
    POST   /services/farm/api/projects/{id}/self-validate-project-assets
    GET    /services/user/api/users/user-info                  (audit setup)
    GET    /services/farm/api/companies/{id}                   (audit setup)
    GET    /services/farm/api/unit-conversions/unit-master?unitType=Area
    POST   /services/utilservice/api/geojson/area                     (audit)
    PUT    /services/farm/api/croppable-areas/area-audit              (audit)
    POST   /services/farm/api/crops/details/filter           (variety lookup)
    GET    /services/farm/api/croppable-areas/{id}                  (edit CA)
    PUT    /services/farm/api/croppable-areas                        (edit CA)
"""

import argparse
import concurrent.futures
import csv
import getpass
import json
import os
import sys
import threading
from datetime import datetime

try:
    import requests
except ImportError:  # pragma: no cover - environment problem, not a logic path
    sys.exit("The 'requests' package is required.  Install it with:  pip install requests")


# ===========================================================================
# ENVIRONMENTS
# ===========================================================================

ENVIRONMENT_API_URLS = {
    "QA1": "https://v2-gcp.cropin.co.in/qa1",
    "QA2": "https://sf-v2-gcp.cropin.co.in/qa2",
    "QA3": "https://sg-v2-gcp.cropin.co.in/qa3",
    "QA4": "https://eu-v2-gcp.cropin.co.in/qa4",
    "QA5": "https://af-v2-gcp.cropin.co.in/qa5",
    "QA6": "https://ca-v2-gcp.cropin.co.in/qa6",
    "QA7": "https://au-v2-gcp.cropin.co.in/qa7",
    "QA8": "https://us-v2-gcp.cropin.co.in/qa8",
    "UAT1": "https://v2uat-gcp.cropin.co.in/uat1",
    "UAT2": "https://sf-v2uat-gcp.cropin.co.in/uat2",
    "Prod": "https://cloud.cropin.in",
}

SSO_PREFIXES = {
    "qa": "https://v2sso-gcp.cropin.co.in/auth/realms/",
    "uat": "https://v2sso-uat-gcp.cropin.co.in/auth/realms/",
    "prod": "https://sso.sg.cropin.in/auth/realms/",
}
SSO_SUFFIX = "/protocol/openid-connect/token"

SOIL_TYPE_ENDPOINT = "/services/farm/api/soil-types"
IRRIGATION_TYPE_ENDPOINT = "/services/master/api/irrigation-types"

TIMEOUT = 60


def resolve_environment(name):
    """'qa3' -> ('QA3', 'https://.../qa3'). Raises on an unknown environment."""
    for key, url in ENVIRONMENT_API_URLS.items():
        if key.lower() == str(name).strip().lower():
            return key, url
    raise SystemExit(
        "Unknown environment '%s'. Known: %s" % (name, ", ".join(ENVIRONMENT_API_URLS))
    )


def sso_url(environment, tenant):
    low = environment.lower()
    prefix = SSO_PREFIXES["qa"] if low.startswith("qa") else (
        SSO_PREFIXES["uat"] if low.startswith("uat") else SSO_PREFIXES["prod"])
    return "%s%s%s" % (prefix, tenant, SSO_SUFFIX)


def fetch_token(environment, tenant, username, password):
    """Password-grant login. Returns the access token."""
    url = sso_url(environment, tenant)
    print("[LOGIN] %s  (tenant: %s, user: %s)" % (url, tenant, username))
    resp = requests.post(
        url,
        data={
            "grant_type": "password",
            "username": username,
            "password": password,
            "client_id": "resource_server",
            "client_secret": "resource_server",
            "scope": "openid",
        },
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        timeout=TIMEOUT,
    )
    if not resp.ok:
        detail = resp.text
        try:
            body = resp.json()
            detail = body.get("error_description") or body.get("error") or detail
        except Exception:
            pass
        raise SystemExit("Login failed (%s): %s" % (resp.status_code, detail))
    token = resp.json().get("access_token")
    if not token:
        raise SystemExit("Login response did not contain an access_token.")
    print("[LOGIN] OK")
    return token


# ===========================================================================
# COLUMNS
# ===========================================================================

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
COLUMN_PROJECT_ID = "Project ID"
COLUMN_COORDINATES = "Coordinates"
COLUMN_VARIETY = "Variety Name"
COLUMN_DOS = "Date of Sowing (YYYY-MM-DD)"

INPUT_COLUMNS = [
    COLUMN_FARMER_NAME,
    COLUMN_FARMER_CODE,
    COLUMN_PHONE,
    COLUMN_USER_ID,
    COLUMN_FARMER_ADDRESS,
    COLUMN_ASSET_NAME,
    COLUMN_SOIL_TYPE,
    COLUMN_IRRIGATION_TYPE,
    COLUMN_DECLARED_AREA,
    COLUMN_ASSET_ADDRESS,
    COLUMN_PROJECT_ID,
    COLUMN_COORDINATES,
    COLUMN_VARIETY,
    COLUMN_DOS,
]

# The sheet must carry every column above; these must also be filled in per row.
OPTIONAL_COLUMNS = [COLUMN_FARMER_ADDRESS, COLUMN_ASSET_ADDRESS]
MANDATORY_COLUMNS = [c for c in INPUT_COLUMNS if c not in OPTIONAL_COLUMNS]

RESULT_COLUMNS = [
    "Farmer ID",
    "Asset ID",
    "CA ID",
    "Audited Area",
    "Variety ID",
    "Farmer Status",
    "Asset Status",
    "Validate Status",
    "Area Audit Status",
    "Crop/DOS Status",
    "Status",
    "Response",
]

STATUS_COLUMNS = ["Farmer Status", "Asset Status", "Validate Status",
                  "Area Audit Status", "Crop/DOS Status"]

SAMPLE_ROW = {
    COLUMN_FARMER_NAME: "QA Farmer 001",
    COLUMN_FARMER_CODE: "QAF001",
    COLUMN_PHONE: "91 9876500001",
    COLUMN_USER_ID: "",
    COLUMN_FARMER_ADDRESS: "Bengaluru, Karnataka, India",
    COLUMN_ASSET_NAME: "QA Asset 001",
    COLUMN_SOIL_TYPE: "Red Soil",
    COLUMN_IRRIGATION_TYPE: "Drip",
    COLUMN_DECLARED_AREA: "1",
    COLUMN_ASSET_ADDRESS: "Bengaluru, Karnataka, India",
    COLUMN_PROJECT_ID: "",
    COLUMN_COORDINATES: "[[[77.10,12.90],[77.11,12.90],[77.11,12.91],[77.10,12.91],[77.10,12.90]]]",
    COLUMN_VARIETY: "",
    COLUMN_DOS: "2026-01-15",
}


# ===========================================================================
# EXCEL / CSV IO
# ===========================================================================

def _have_openpyxl():
    try:
        import openpyxl  # noqa: F401
        return True
    except ImportError:
        return False


def make_template(path):
    """Writes an empty input file with the expected header and one sample row."""
    if _have_openpyxl() and path.lower().endswith((".xlsx", ".xlsm")):
        import openpyxl
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Data"
        ws.append(INPUT_COLUMNS)
        ws.append([SAMPLE_ROW.get(c, "") for c in INPUT_COLUMNS])
        for i, col in enumerate(INPUT_COLUMNS, 1):
            ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = max(14, len(col) + 2)
        wb.save(path)
    else:
        if path.lower().endswith((".xlsx", ".xlsm")):
            path = os.path.splitext(path)[0] + ".csv"
            print("[TEMPLATE] openpyxl is not installed - writing CSV instead.")
        with open(path, "w", newline="", encoding="utf-8-sig") as fh:
            writer = csv.DictWriter(fh, fieldnames=INPUT_COLUMNS)
            writer.writeheader()
            writer.writerow(SAMPLE_ROW)
    print("[TEMPLATE] Written: %s" % os.path.abspath(path))
    print("[TEMPLATE] Mandatory in every row: %s" % ", ".join(MANDATORY_COLUMNS))


def read_rows(path):
    """
    Reads the input sheet into a list of dicts (header row = keys).
    Stops with a clear error when a required column is not in the sheet.
    """
    if not os.path.exists(path):
        raise SystemExit("Input file not found: %s" % path)

    if path.lower().endswith((".xlsx", ".xlsm")):
        if not _have_openpyxl():
            raise SystemExit("Reading .xlsx needs openpyxl.  pip install openpyxl")
        import openpyxl
        wb = openpyxl.load_workbook(path, data_only=True)
        ws = wb.active
        rows_iter = ws.iter_rows(values_only=True)
        try:
            header = [str(h).strip() if h is not None else "" for h in next(rows_iter)]
        except StopIteration:
            raise SystemExit("Input file is empty: %s" % path)
        rows = []
        for raw in rows_iter:
            if raw is None or all(v is None or str(v).strip() == "" for v in raw):
                continue
            rows.append({header[i]: raw[i] for i in range(len(header)) if header[i]})
    else:
        with open(path, newline="", encoding="utf-8-sig") as fh:
            reader = csv.DictReader(fh)
            header = [h.strip() for h in (reader.fieldnames or [])]
            rows = [r for r in reader if any(str(v or "").strip() for v in r.values())]

    missing = [c for c in INPUT_COLUMNS if c not in header]
    if missing:
        raise SystemExit(
            "These columns are missing from %s:\n  %s\n\n"
            "The sheet must have all of: %s\n"
            "Run --make-template to get a correct sheet."
            % (os.path.basename(path), "\n  ".join(missing), ", ".join(INPUT_COLUMNS)))
    return rows


def write_rows(path, rows, input_columns):
    """Writes results. Falls back to CSV when openpyxl is missing."""
    columns = list(input_columns) + [c for c in RESULT_COLUMNS if c not in input_columns]
    if path.lower().endswith((".xlsx", ".xlsm")) and not _have_openpyxl():
        path = os.path.splitext(path)[0] + ".csv"
        print("[OUTPUT] openpyxl is not installed - writing CSV instead.")

    if path.lower().endswith((".xlsx", ".xlsm")):
        import openpyxl
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Results"
        ws.append(columns)
        for row in rows:
            ws.append([_cell(row.get(c, "")) for c in columns])
        for i, col in enumerate(columns, 1):
            ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = max(14, min(len(col) + 4, 50))
        wb.save(path)
    else:
        with open(path, "w", newline="", encoding="utf-8-sig") as fh:
            writer = csv.DictWriter(fh, fieldnames=columns, extrasaction="ignore")
            writer.writeheader()
            for row in rows:
                writer.writerow({c: _cell(row.get(c, "")) for c in columns})
    return path


def _cell(value):
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value)
    if isinstance(value, (int, float, str)):
        return value
    return str(value)


# ===========================================================================
# SMALL HELPERS
# ===========================================================================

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


def parse_sowing_date(value):
    """'2026-01-31' / a date cell -> '2026-01-31T00:00:00.000+0000'. None if unusable."""
    if value is None or text(value) == "":
        return None
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%dT00:00:00.000+0000")
    raw = text(value)
    if "T00:00:00.000+0000" in raw:
        return raw
    if len(raw) >= 10 and raw[4] in ("-", "/") and raw[7] in ("-", "/"):
        prefix = raw[:10].replace("/", "-")
        try:
            datetime.strptime(prefix, "%Y-%m-%d")
        except ValueError:
            return None
        return "%sT00:00:00.000+0000" % prefix
    for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%m/%d/%Y"):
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
        return None, "%s is not valid JSON" % COLUMN_COORDINATES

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


# ===========================================================================
# ROW VALIDATION - everything the five APIs need must be in the sheet
# ===========================================================================

def validate_row(row):
    """
    Returns a list of problems with this row, '' when the row is complete.
    Checked before any API is called, so a row never half-creates data because
    of a value the sheet was missing.
    """
    problems = []

    for column in MANDATORY_COLUMNS:
        if not text(row.get(column)):
            problems.append("%s is missing" % column)

    if text(row.get(COLUMN_PHONE)) and split_phone(row.get(COLUMN_PHONE)) is None:
        problems.append("%s must look like '91 9876543210' (country code, space, number)"
                        % COLUMN_PHONE)

    if text(row.get(COLUMN_USER_ID)) and as_id(row.get(COLUMN_USER_ID)) is None:
        problems.append("%s must be a number" % COLUMN_USER_ID)

    if text(row.get(COLUMN_DECLARED_AREA)):
        try:
            float(text(row.get(COLUMN_DECLARED_AREA)))
        except ValueError:
            problems.append("%s must be a number" % COLUMN_DECLARED_AREA)

    if text(row.get(COLUMN_COORDINATES)):
        _, error = parse_coordinates(row.get(COLUMN_COORDINATES))
        if error:
            problems.append(error)

    if text(row.get(COLUMN_DOS)) and not parse_sowing_date(row.get(COLUMN_DOS)):
        problems.append("%s is not a usable date - use YYYY-MM-DD" % COLUMN_DOS)

    return problems


# ===========================================================================
# API CLIENT - one object carries base url, token and the cached lookups
# ===========================================================================

class Client(object):
    def __init__(self, base_url, token):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.session = requests.Session()
        self._lock = threading.Lock()
        self._soil_types = None
        self._irrigation_types = None
        self._variety_cache = {}
        self._audit_setup = None

    # -- low level ---------------------------------------------------------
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

    # -- master data -------------------------------------------------------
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

    def variety_id(self, name):
        """Variety (crop child) id by name. None when not found."""
        key = name.strip().lower()
        with self._lock:
            if key in self._variety_cache:
                return self._variety_cache[key]
        found = None
        try:
            resp = self.post_json(
                "/services/farm/api/crops/details/filter?page=0&size=100&sort=name,asc",
                {"search": name},
            )
            if resp.ok:
                for crop in resp.json() or []:
                    for child in crop.get("children", []) or []:
                        if str(child.get("name", "")).strip().lower() == key:
                            found = child.get("id")
                            break
                    if found:
                        break
            else:
                log("[VARIETY] '%s' lookup failed: %s" % (name, api_error(resp)))
        except Exception as exc:
            log("[VARIETY] '%s' lookup error: %s" % (name, exc))
        if found:
            with self._lock:
                self._variety_cache[key] = found
            log("[VARIETY] '%s' -> ID %s" % (name, found))
        else:
            log("[VARIETY] '%s' -> not found" % name)
        return found

    # -- area audit setup (company area unit + Acre->unit factor) ----------
    def audit_setup(self):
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


# ===========================================================================
# STEPS - each returns (status, message) and fills ids on the row
# ===========================================================================

def step_farmer(client, row):
    """POST /services/farm/api/farmers. Sets row['Farmer ID']."""
    name = text(row.get(COLUMN_FARMER_NAME))
    code = text(row.get(COLUMN_FARMER_CODE))
    user_id = as_id(row.get(COLUMN_USER_ID))
    country_code, mobile = split_phone(row.get(COLUMN_PHONE))

    payload = {
        "data": {"mobileNumber": mobile, "countryCode": country_code},
        "firstName": name,
        "farmerCode": code,
        "assignedTo": [{"id": user_id, "name": "User_%s" % user_id}],
        "address": address_payload(row.get(COLUMN_FARMER_ADDRESS)),
    }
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
    log("[FARMER] %s (%s) -> ID %s" % (name, code, farmer_id))
    return "Pass", "Farmer created"


def step_asset(client, row):
    """POST /services/farm/api/assets. Sets row['Asset ID']."""
    asset_name = text(row.get(COLUMN_ASSET_NAME))
    farmer_id = as_id(row.get("Farmer ID"))
    if not farmer_id:
        return "Fail", "Farmer ID is missing."
    declared_area = float(text(row.get(COLUMN_DECLARED_AREA)))

    soil_name = text(row.get(COLUMN_SOIL_TYPE))
    soil_id = client.soil_type_id(soil_name)
    if not soil_id:
        return "Fail", "%s '%s' not found in this environment." % (COLUMN_SOIL_TYPE, soil_name)

    irrigation_name = text(row.get(COLUMN_IRRIGATION_TYPE))
    irrigation_id = client.irrigation_type_id(irrigation_name)
    if not irrigation_id:
        return "Fail", "%s '%s' not found in this environment." % (COLUMN_IRRIGATION_TYPE, irrigation_name)

    payload = {
        "declaredArea": {"count": declared_area},
        "name": asset_name,
        "ownerId": farmer_id,
        "soilType": {"id": soil_id},
        "irrigationType": {"id": irrigation_id},
        "address": address_payload(row.get(COLUMN_ASSET_ADDRESS)),
        "data": {},
    }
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
    log("[ASSET] %s -> ID %s (farmer %s)" % (asset_name, asset_id, farmer_id))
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
        "areaAudit": {
            "geoInfo": geo_payload,
            "latitude": latitude,
            "longitude": longitude,
            "channel": "mobile",
        },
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
    Adds Variety and Date of Sowing to the CA.
    Reads the CA, sets varietyId / sowingDate and carries the area counts
    forward so the area audit written in the previous step is not wiped.
    """
    ca_id = as_id(row.get("CA ID"))
    if not ca_id:
        return "Fail", "CA ID is missing."

    variety_name = text(row.get(COLUMN_VARIETY))
    variety_id = client.variety_id(variety_name)
    if not variety_id:
        return "Fail", "%s '%s' not found in this environment." % (COLUMN_VARIETY, variety_name)
    row["Variety ID"] = variety_id

    sowing_date = parse_sowing_date(row.get(COLUMN_DOS))
    if not sowing_date:
        return "Fail", "%s is not a usable date - use YYYY-MM-DD." % COLUMN_DOS

    try:
        get_resp = client.get("/services/farm/api/croppable-areas/%s" % int(ca_id))
    except requests.RequestException as exc:
        return "Fail", "CA fetch request failed: %s" % exc
    if not get_resp.ok:
        return "Fail", "Failed to fetch CA details: %s" % api_error(get_resp)
    ca_data = get_resp.json() or {}

    ca_data["varietyId"] = variety_id
    ca_data["sowingDate"] = sowing_date

    # Keep the area figures the CA already has - leaving them out of this PUT
    # erases the area audit written in the previous step.
    ca_data["usableAreaCount"] = (ca_data.get("usableArea") or {}).get("count")
    ca_data["declaredAreaCount"] = (ca_data.get("declaredArea") or {}).get("count")
    ca_data["auditedAreaCount"] = (ca_data.get("auditedArea") or {}).get("count", "")
    if "caLinkFarmers" not in ca_data:
        ca_data["caLinkFarmers"] = []

    try:
        put_resp = client.put_json("/services/farm/api/croppable-areas", ca_data)
    except requests.RequestException as exc:
        return "Fail", "CA update request failed: %s" % exc
    if not put_resp.ok:
        return "Fail", "Failed to update CA: %s" % api_error(put_resp)

    log("[CROP/DOS] CA %s updated (variety=%s, dos=%s)" % (ca_id, variety_id, sowing_date))
    return "Pass", "Crop and Date of Sowing updated"


# ===========================================================================
# ORCHESTRATION - every row runs the whole flow
# ===========================================================================

def farmer_key(row):
    """Rows repeating the same Farmer Code share one farmer."""
    return text(row.get(COLUMN_FARMER_CODE)).lower()


def note(row, message):
    if message:
        row.setdefault("_messages", []).append(message)


def run_flow(client, rows, workers, dry_run=False):
    """Validates every row, then runs the five steps, step by step."""
    for row in rows:
        row["_messages"] = []
        row["_problems"] = validate_row(row)
        for column in STATUS_COLUMNS:
            row[column] = "Skipped" if row["_problems"] else ""
        row["Farmer ID"] = ""
        row["Asset ID"] = ""
        row["CA ID"] = ""
        row["Audited Area"] = ""
        row["Variety ID"] = ""
        if row["_problems"]:
            note(row, "Missing input: %s" % "; ".join(row["_problems"]))

    good = [row for row in rows if not row["_problems"]]
    bad = [row for row in rows if row["_problems"]]
    log("[CHECK] %d row(s) complete, %d row(s) incomplete" % (len(good), len(bad)))
    for i, row in enumerate(rows, 1):
        if row["_problems"]:
            log("  row %d (%s / %s): %s"
                % (i, text(row.get(COLUMN_FARMER_NAME)) or "no farmer name",
                   text(row.get(COLUMN_ASSET_NAME)) or "no asset name",
                   "; ".join(row["_problems"])))

    if dry_run:
        for row in rows:
            row.pop("_problems", None)
            row.pop("_messages", None)
        return rows

    # ---- STEP 1: farmers (one per Farmer Code) ---------------------------
    groups = {}
    for row in good:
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
    todo = _ready(good, "Farmer Status", "Asset Status")
    if todo:
        log("\n===== STEP 2: ASSET  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_asset(client, r), todo, workers)):
            row["Asset Status"] = status
            if status != "Pass":
                note(row, "Asset: %s" % message)

    # ---- STEP 3: assign & validate ---------------------------------------
    todo = _ready(good, "Asset Status", "Validate Status")
    if todo:
        log("\n===== STEP 3: ASSIGN & VALIDATE  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_validate(client, r), todo, workers)):
            row["Validate Status"] = status
            if status != "Pass":
                note(row, "Validate: %s" % message)

    # ---- STEP 4: area audit ----------------------------------------------
    todo = _ready(good, "Validate Status", "Area Audit Status")
    if todo:
        log("\n===== STEP 4: AREA AUDIT  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_area_audit(client, r), todo, workers)):
            row["Area Audit Status"] = status
            if status != "Pass":
                note(row, "Area Audit: %s" % message)

    # ---- STEP 5: crop + date of sowing -----------------------------------
    todo = _ready(good, "Validate Status", "Crop/DOS Status")
    if todo:
        log("\n===== STEP 5: CROP & DATE OF SOWING  (%d) =====" % len(todo))
        for row, (status, message) in zip(todo, in_parallel(
                lambda r: step_crop_dos(client, r), todo, workers)):
            row["Crop/DOS Status"] = status
            if status != "Pass":
                note(row, "Crop/DOS: %s" % message)

    # ---- overall verdict --------------------------------------------------
    for row in rows:
        row.pop("_problems", None)
        statuses = [row.get(c) for c in STATUS_COLUMNS]
        all_ok = all(s == "Pass" for s in statuses)
        row["Status"] = "Pass" if all_ok else "Fail"
        messages = row.pop("_messages", [])
        row["Response"] = "; ".join(messages) if messages else (
            "Success" if all_ok else "Not completed")
    return rows


def _ready(rows, previous_status, own_status):
    """
    Rows whose previous step passed; the rest are marked Skipped.
    No message is added for a skip - the step's own status column says it, and
    the failure that caused it is already in Response.
    """
    todo = []
    for row in rows:
        if row.get(previous_status) == "Pass":
            todo.append(row)
        else:
            row[own_status] = "Skipped"
    return todo


def summarise(rows):
    passed = sum(1 for r in rows if r.get("Status") == "Pass")
    log("\n===== SUMMARY =====")
    log("Rows: %d | Pass: %d | Fail: %d" % (len(rows), passed, len(rows) - passed))
    for i, row in enumerate(rows, 1):
        log("  %d. %s | farmer=%s asset=%s CA=%s | %s"
            % (i, row.get("Status"), row.get("Farmer ID") or "-",
               row.get("Asset ID") or "-", row.get("CA ID") or "-",
               row.get("Response")))


# ===========================================================================
# CLI
# ===========================================================================

def main(argv=None):
    parser = argparse.ArgumentParser(
        description="QA Data Setup - standalone Farmer -> Asset -> CA -> Audit -> Crop/DOS creator.",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", help="Input .xlsx or .csv")
    parser.add_argument("--output", help="Where to write results (default: <input>_results.xlsx)")
    parser.add_argument("--make-template", metavar="FILE",
                        help="Write an empty input file with the expected columns and exit")
    parser.add_argument("--env", default="QA3", help="Environment (default QA3)")
    parser.add_argument("--tenant", help="Tenant / realm, e.g. cropin")
    parser.add_argument("--username", help="Login user")
    parser.add_argument("--password", help="Login password (omit to be prompted)")
    parser.add_argument("--token", help="Bearer token; skips login")
    parser.add_argument("--workers", type=int, default=5, help="Parallel rows per step (default 5)")
    parser.add_argument("--dry-run", action="store_true",
                        help="Check the sheet and report what is missing, call no API")
    parser.add_argument("--env-list", action="store_true", help="List known environments and exit")
    args = parser.parse_args(argv)

    if args.env_list:
        for name, url in ENVIRONMENT_API_URLS.items():
            print("  %-6s %s" % (name, url))
        return 0

    if args.make_template:
        make_template(args.make_template)
        return 0

    if not args.input:
        parser.error("--input is required (or use --make-template FILE)")

    environment, base_url = resolve_environment(args.env)
    rows = read_rows(args.input)
    if not rows:
        raise SystemExit("No data rows found in %s" % args.input)
    input_columns = list(rows[0].keys())
    log("[INPUT] %s: %d row(s)" % (os.path.abspath(args.input), len(rows)))

    client = None
    if not args.dry_run:
        token = args.token
        if not token:
            if not args.tenant or not args.username:
                parser.error("--tenant and --username are required (or pass --token)")
            password = args.password or os.environ.get("QA_PASSWORD") or getpass.getpass(
                "Password for %s on %s/%s: " % (args.username, environment, args.tenant))
            token = fetch_token(environment, args.tenant, args.username, password)
        client = Client(base_url, token)
        log("[ENV] %s -> %s" % (environment, base_url))

    started = datetime.now()
    run_flow(client, rows, max(1, args.workers), dry_run=args.dry_run)

    if args.dry_run:
        log("\n[DRY-RUN] %d row(s) read, no API was called." % len(rows))
        return 0

    summarise(rows)
    log("Elapsed: %s" % (datetime.now() - started))

    output = args.output or (os.path.splitext(args.input)[0] + "_results.xlsx")
    written = write_rows(output, rows, input_columns)
    log("[OUTPUT] %s" % os.path.abspath(written))
    return 0 if all(r.get("Status") == "Pass" for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
