# Deforestation Data Creation - tenant script groups SOP

**Internal only** (this folder is never deployed). Written against the code as it is on 2026-12-17.
Files: `Converted Scripts/Deforestation_Data_Creation_Default.py`, `System/scripts_registry.json`,
`createbulkdata.html`, `script.js`, `Internal Tests/python/test_deforestation_data_creation.py`,
`Internal Tests/js/tenant_script_groups.test.js`.

---

## 1. What this is

`Deforestation Data Creation` is the first **script group**: one entry in the Select Script dropdown
that owns **several script files, one per tenant** (today: `Default` and `batmx`). The bulk data page shows a **Tenant** dropdown
when such a script is selected, and runs the file of the tenant picked.

Every tenant runs the **same steps, in the same order, against the same APIs**. Steps 1-3 always
run; steps 4 and 5 are **optional tick boxes, never ticked by default**:

| # | Step | API |
|---|---|---|
| 1 | Add Farmer | `POST /services/farm/api/farmers` (multipart `dto`) |
| 2 | Add Asset | `POST /services/farm/api/assets` (multipart `dto`) |
| 3 | Assign + Validate to Project (creates the CA) | `POST /services/farm/api/projects/{id}/probable-assets` then `POST .../self-validate-project-assets?cloneFlag=false` |
| 4 | Area Audit (V1 logic) - **optional** | `POST /services/utilservice/api/geojson/area` then `PUT /services/farm/api/croppable-areas/area-audit` |
| 5 | Crop (Variety) + Date of Sowing - **optional** | `GET /services/farm/api/croppable-areas/{id}` then `PUT /services/farm/api/croppable-areas` |

**Only the payload attributes differ between tenants**, and they live in one block at the top of
each file. Everything from the `COMMON FLOW` marker down is byte-identical in every variant - a
regression test compares the files, so the shared flow cannot drift. That is the whole point of the group: a new
tenant request is a payload change, so it becomes a new script file and a new dropdown option -
never a change to the flow, and never a change to another tenant's file.

### Optional steps (`optionalSteps`)

`Area Audit` and `Add Crop / DOS` are tick boxes under the Tenant dropdown. They start **unticked**
on every script selection, and an unticked step:
- is **not run** - the script reports its status column as `Skipped` and it never fails the row
  (`Status` is Pass when every step that *ran* passed);
- has its columns **left out of the downloaded template** (`Coordinates` for Area Audit;
  `Variety ID` + `Date of Sowing (YYYY-MM-DD)` for Crop / DOS);
- has its columns **not mandatory on import**, and their format is not checked either - so a sheet
  exported without them uploads and runs cleanly.

The page sends the ticked keys as `envConfig.optionalSteps` (e.g. `["areaAudit"]`); the script reads
them with `enabled_steps()`. Absent key = no optional step, so a run outside the page (test run,
direct runner call) does farmer -> asset -> assign & validate only.

### Rules that hold for every tenant

- **No variant sends a unit on `declaredArea`** - only `count`. The asset API ignores `unit`,
  `unitName` and `unitSymbol` (all three verified on QA7) and reads the count in the COMPANY's area
  unit. A new tenant that lists a declared-unit column keeps it in the sheet as documentation of
  intent, but must NOT put it in the payload.
- **The farmer payload always carries a `data` object**, even an empty one: the farmer API answers
  **HTTP 500** when that key is missing from the body (verified against QA7 on 2026-12-17; the same
  payload with `"data": {}` is created normally). `Default` fills it with the phone number, `batmx`
  sends `{}`.
- **The farmer payload always carries `farmerCode`.** A tenant whose sheet has no farmer code
  column sends the **farmer name** as the code (`batmx` does). Enforced for every registered
  variant by `Internal Tests/python/test_deforestation_group_rules.py`.
- Steps 1-3 always run; steps 4 and 5 only when ticked.
- **A missing value only stops its own step** (2026-12-18). These sheets come from CS
  data-creation requests of thousands of rows, so one blank cell must never throw a row away. The
  row gets everything it CAN, and the download names - per step - what it could not. See
  [1b. Partial rows](#1b-partial-rows-a-missing-value-stops-only-its-own-step).
- The `COMMON FLOW` section is byte-identical in every variant.
- There is **no `Tenant` output column** - the tenant appears in the run log
  (`[STEPS] tenant '<name>'`) and in the Tenant dropdown, not in the results table or the export.

Properties of the flow, same for every tenant:
- All new data: no existing farmer, no existing asset, no existing CA.
- Every API input comes from the sheet. There are no dropdowns and no hidden defaults.
- Addresses are **plain text** (`address.formattedAddress`). No geocoding, no `Geocoding_api_key`.
- Area Audit uses the **V1** logic: company area unit from `user-info` + `/companies/{id}`, the
  Acre -> company unit factor from `unit-conversions/unit-master?unitType=Area`, and the polygon
  from the sheet's `Coordinates` column (never a generated square, never a boundary box).
- Step 5 carries `usableAreaCount` / `declaredAreaCount` / `auditedAreaCount` / `caLinkFarmers`
  forward on the CA PUT, so the audit written in step 4 is **not** erased (the bug that wiped
  CA 4248052 in the PR combined flow).
- **One farmer, many assets - two ways to write it in the sheet, both giving ONE farmer:**
  1. *Repeat the farmer.* Rows repeating the same value in the tenant's `FARMER_KEY_COLUMNS`
     (`Farmer Code` on Default, `Farmer Name` on `batmx`) create that farmer once and hang every
     asset of those rows off it.
  2. *Leave the farmer columns empty.* A row whose farmer columns are **all** empty is a
     CONTINUATION of the row above it - another asset for that same farmer. The flow copies the
     farmer values down before validating (`carry_farmer_details_down`), so the row is not failed
     for missing mandatory farmer columns and ends up with the same farmer key, hence the same
     farmer id. This is the form the sheet takes when it is exported from asset data: farmer
     details on the first row of each farmer, asset details on every row.

  A row with only SOME farmer columns filled is **not** a continuation - it is an ordinary row, and
  a missing mandatory column is still reported, as always. A continuation row with nothing above it
  (the first row of the sheet) fails with its missing mandatory columns, as it should.

## 1b. Partial rows: a missing value stops only its own step

Every step is judged on its own input, before any API call is made. A step whose input is missing
or unusable is **never attempted** - the input is mandatory for that call - but the steps that CAN
run still run.

| Missing in the sheet | What still runs | Row ends |
|---|---|---|
| a farmer column | nothing | `Fail` |
| an asset column | Add Farmer | `Fail` |
| `Project ID` | Add Farmer, Add Asset | `Fail` |
| `Coordinates` | everything but the Area Audit | `Partial` |
| `Variety ID` | everything but the Crop | `Partial` |
| `Date of Sowing` | everything but the Date of Sowing | `Partial` |

**Farmer and asset values stay mandatory.** The row cannot exist without them, so there is nothing
to finish later: those rows are a `Fail`, named with our own message, and no API call is made.
Only the optional steps' values can be left out.

**Missing vs unusable.** A stage whose columns are ALL empty was *not provided*: its status reads
`Skipped`. A stage that HAS a value which cannot be used (an unparseable date, a non-numeric
variety id, invalid coordinates) reads `Fail`. Both leave the other steps alone; both name the
reason in `Response`. For a step with more than one mandatory column, a half-filled set is a data
mistake, so it is a `Fail` with the missing column names - never a silent skip.

**Crop and Date of Sowing are two stages but ONE API call.** The sheet has two inputs and the
download has two statuses (`Crop Status`, `DOS Status`). The single PUT carries whichever halves
the row supplies; the half that was not provided is left untouched on the CA and its own status
says so. A row with neither makes no call at all.

**`Status` values:**

| Value | Meaning |
|---|---|
| `Pass` | every step that was asked for passed |
| `Partial` | Farmer, Asset and Validate passed, but an optional step did not run or failed - the row exists and only needs finishing |
| `Fail` | Farmer, Asset or Validate did not pass - nothing worth keeping |

`Partial` rows are the hand-off: `Farmer ID`, `Asset ID` and `CA ID` are filled in as far as the row
got, so the user finishes them with the individual scripts in the tool (Area Audit, Add Crop/DOS)
or in the web application.

## 2. Input and output

Input columns (tenant `Default`). All mandatory except the two addresses and the optional-step
columns, which are mandatory **only when their step is ticked**:

| Column | When |
|---|---|
| `Farmer Name`, `Farmer Code`, `Phone Number` ("91 9876543210"), `AssignedTo User ID`, `Asset Name`, `Soil Type`, `Irrigation Type`, `Declared Area`, `Project ID` | always mandatory |
| `Farmer Address`, `Asset Address` | always optional (blank = no address sent) |
| `Coordinates` | only with **Area Audit** ticked |
| `Variety ID`, `Date of Sowing (YYYY-MM-DD)` | only with **Add Crop / DOS** ticked |

**Mandatory-column guard (never remove):** mandatory means the COLUMN must be in the sheet - the
page still refuses an upload that is missing one. A mandatory value that is missing or unusable is
checked **before any API call**, and stops its own step (see
[1b](#1b-partial-rows-a-missing-value-stops-only-its-own-step)). Nothing is ever created from a
value the script has not accepted.

Output columns: `Farmer ID`, `Asset ID`, `CA ID`, `Audited Area`,
`Farmer Status`, `Asset Status`, `Validate Status`, `Area Audit Status`, `Crop Status`,
`DOS Status`, `Status`, `Response`.

A step status is:

| Status | Meaning |
|---|---|
| `Pass` | the step ran and succeeded |
| `Fail` | its input is there but unusable, or the API rejected it |
| `Skipped` | the step was not ticked, OR its value was not provided, OR an earlier step of that row did not pass |

`Status` is `Pass` / `Partial` / `Fail` as set out in
[1b](#1b-partial-rows-a-missing-value-stops-only-its-own-step). `Response` names every step that
did not finish and why (`Asset: Failed to create asset: HTTP 400: ...`,
`Area Audit: not done - Coordinates not provided`), and reads `Success` only when the row passed
in full.

## 3. Registry shape (the group)

```jsonc
{
  "name": "Deforestation Data Creation",
  "filename": "Deforestation_Data_Creation_Default.py",   // fallback if the UI sends no tenant
  "team": "Both",                                          // QA + CS dropdowns
  "columns": [ ... ], "outputColumns": [ ... ],
  "optionalSteps": [                                       // tick boxes, never on by default
    { "key": "areaAudit", "label": "Area Audit",
      "statusColumn": "Area Audit Status", "columns": ["Coordinates"] },
    { "key": "cropDos", "label": "Add Crop / DOS",
      "statusColumns": ["Crop Status", "DOS Status"],   // one tick box, two results
      "columns": ["Variety ID", "Date of Sowing (YYYY-MM-DD)"] }
  ],
  "tenantConfig": {
    "label": "Tenant",            // dropdown label; "<label> *" is shown
    "default": "Default",         // pre-selected tenant
    "variants": [
      { "tenant": "Default",
        "filename": "Deforestation_Data_Creation_Default.py",
        "description": "Standard payload - no tenant-specific attributes."
        // optional: "columns": [...], "outputColumns": [...] when that tenant's sheet differs
      }
    ]
  }
}
```

`tenantConfig` and `optionalSteps` are the only new registry keys, and both are opt-in.
**A registry entry without them behaves exactly as before** - no Tenant dropdown, no tick boxes,
filename straight from `filename`, every declared column mandatory.
`optionalSteps[].columns` must name columns that exist in `columns`; a step's `key` must match a
key in the script's `OPTIONAL_STEPS`.

## 3b. Inside a tenant file

Each variant file is two parts:

```
# ===== TENANT PAYLOAD CONFIG  -  the ONLY part a tenant variant changes =====
TENANT                 "Default" / "batmx" - also written to the Tenant output column
COLUMN_*               this tenant's column names
SHEET_COLUMNS          [{"name", "mandatory"}] farmer+asset columns, in sheet order.
                       mandatory False = a blank cell does NOT fail the row; the
                       attribute is sent empty instead.
FARMER_KEY_COLUMNS     rows sharing these values share one farmer
FARMER_COLUMNS         every farmer column, in sheet order. A row with ALL of
                       them empty continues the farmer of the row above; these
                       are the values carried down. Must contain
                       FARMER_KEY_COLUMNS, and every name must be in
                       SHEET_COLUMNS (a group-rule test checks both).
AREA_AUDIT_EXTRAS      extra attributes for step 4's payload
CROPPABLE_AREA_EXTRAS  extra attributes for step 5's payload
farmer_problems(row)              value checks for this tenant's FARMER columns.
                                  These stop Add Farmer, and with it the row.
asset_problems(row)               value checks for its ASSET columns. These stop
                                  Add Asset only - the farmer is still created.
                                  Keeping the two apart is what lets a row with
                                  bad asset data still get its farmer; a
                                  group-rule test checks every variant has both.
build_farmer_payload(client,row)  -> (payload, error)   body of POST /farmers
build_asset_payload(client,row,farmer_id) -> (payload, error)  body of POST /assets
                                  farmer_id is 'belongs to' / ownerId
# ===== COMMON FLOW  -  identical in every tenant variant =====
```

The common flow adds `Project ID` and the optional-step columns to the sheet after
`SHEET_COLUMNS`, validates mandatory columns (per selected step) plus `tenant_problems`, runs the
five steps and writes the result columns. A tenant never edits it.

### The two tenants today

| | `Default` | `batmx` |
|---|---|---|
| Farmer payload | `firstName`, `farmerCode`, `data.mobileNumber`/`countryCode`, `assignedTo`, `address.formattedAddress` | `firstName`, `farmerCode` (= the farmer name), `assignedTo`, `address` (4 keys below) |
| Asset payload | `name`, `ownerId`, `declaredArea.count`, `soilType.id`, `irrigationType.id`, `address.formattedAddress`, `data` | `name`, `ownerId`, `declaredArea.count` + `declaredArea.unit`, `address` (4 keys below) |
| Farmer key | `Farmer Code` | `Farmer Name` (no farmer code on this tenant) |
| Lookups | soil + irrigation master data | none |

`batmx` address mapping (the platform address object, same keys Google geocoding fills - this flow
does no geocoding, the values come from the sheet):

| Sheet column | Address attribute | Label in the app |
|---|---|---|
| `Farmer Address` / `Asset Address` | `formattedAddress` | Formatted address |
| `Farmer Country` / `Asset Country` | `country` | Country |
| `Farmer District` / `Asset District` (not mandatory) | `administrativeAreaLevel2` | District |
| `Farmer Village` / `Asset Village` (not mandatory) | `sublocalityLevel2` | Village |

The app's full address form, which is where these labels come from - use it before mapping a new
tenant's address columns: `administrativeAreaLevel1` STATE, `administrativeAreaLevel2` DISTRICT,
`locality` **CITY**, `sublocalityLevel1` REGION, `sublocalityLevel2` VILLAGE, `postalCode` Pin Code,
`landmark` Landmark. `locality` looks like the obvious home for a village and is not: it shows on the
profile as the City.

A blank non-mandatory cell sends the attribute as `null` (the file's `EMPTY` constant), matching an
address component the geocoder did not return; the row still runs. There is no declared-unit column:
`declaredArea` carries only `count` (see caveat D7).

## 4. UI behaviour (`script.js`, `createbulkdata.html`)

- `loadCustomScripts` copies `tenantConfig` onto the template (one additive line).
- `handleScriptSelection` -> `setupTenantVariants(template)`: fills and shows
  `#tenant-variant-group` when the template has variants, hides it otherwise.
- The default tenant is selected automatically, so Execute works without touching the dropdown.
- `applyTenantVariant` remembers the picked variant and, if that variant declares its own
  `columns`/`outputColumns`, swaps them in.
- `setupOptionalSteps` builds the tick boxes (always unticked) into `#optional-steps-list`.
- `resolveScriptColumns` is the single place that decides the working columns:
  `template.__allColumns` (registry, captured once) -> `template.__tenantColumns` (active tenant)
  -> minus the columns of every unticked step -> `template.columns`. Template download, the
  template info panel and upload validation all read `template.columns`, so they follow
  automatically. Nothing is lost: unticking and re-ticking restores the columns from
  `__allColumns`.
- Execute adds `config.optionalSteps = [...ticked keys]` **only** for a template that declares
  `optionalSteps` (`optionalStepsForRun` returns `null` otherwise), so no other script's envConfig
  gains a key.
- Execute: `const scriptFilename = tenantScriptFilename() || template.filename || selectedDataType;`
  `tenantScriptFilename()` returns `null` for every script without `tenantConfig`, so the legacy
  path is byte-for-byte the old behaviour.
- `handleTeamSelection` and a script change call `hideTenantVariants()` + `hideOptionalSteps()`;
  `handleScriptSelection` calls `setupOptionalSteps(template)` first (resets the ticks) and then
  `setupTenantVariants(template)`.
- The audit trail records the group name (`script: selectedDataType`); the tenant is in the
  results sheet's `Tenant` column.

## 5. How to add a new tenant (the standard request)

1. **Copy** `Converted Scripts/Deforestation_Data_Creation_Default.py` to
   `Converted Scripts/Deforestation_Data_Creation_<Tenant>.py` (and rewrite the header docstring
   for that tenant).
2. **Change only the TENANT PAYLOAD CONFIG block** - the items listed in §3b: `TENANT`, the
   `COLUMN_*` names, `SHEET_COLUMNS` (with `mandatory: False` for every "NM" column),
   `FARMER_KEY_COLUMNS`, `FARMER_COLUMNS`, `farmer_problems`, `asset_problems`,
   `build_farmer_payload`,
   `build_asset_payload`, and the
   two optional-step extras dicts. `build_farmer_payload` **must** set `farmerCode` - use the
   farmer name when the tenant has no column for it. Everything from the `COMMON FLOW` marker down must stay
   byte-identical - the optional-step machinery (`OPTIONAL_STEPS`, `enabled_steps`,
   `mandatory_columns`) and the per-step checking (`row_problems`, `stage_supplied`, the
   `Partial` verdict) are part of it and are inherited as is. A new tenant gets the partial
   behaviour for free: put each check in the right one of `farmer_problems` / `asset_problems`
   and mark every optional column `mandatory: False` only if it really may be blank. If a request needs a change *below*
   the marker, it is not a payload change - raise it instead of editing one tenant's copy.
3. **Register** the variant: add
   `{ "tenant": "<Tenant>", "filename": "...", "description": "...", "columns": [...] }` to
   `tenantConfig.variants` of the `Deforestation Data Creation` entry in
   `System/scripts_registry.json`. `columns` is needed whenever that tenant's sheet differs from the
   group's (it did for `batmx`); its names must match the script's `INPUT_COLUMNS`, and the
   optional-step columns must be among them. Also give the variant
   `"groupByColumn": "<its FARMER_KEY_COLUMNS[0]>"` - that is what keeps one farmer's rows in a
   single batch, so a continuation row is never split away from the row it continues (the group
   entry already carries `"groupByFillDown": true`, which tells the page a blank key means "same as
   the row above").
4. **Test**: `python "Internal Tests/run_regression.py"` (the JS test checks every registered
   variant's file exists; the Python test runs the Default flow end to end offline).
5. **Deploy**: `sync_push.bat` - `Converted Scripts/` and `System/` are already synced, and
   `Converted Scripts/*.py` is whitelisted in both `.gitignore` files. No new folder is involved.

Do **not** change `Deforestation_Data_Creation_Default.py` for another tenant's request, and do not
give two tenants the same file.

## 6. Tests

| Test | Covers |
|---|---|
| `Internal Tests/python/test_deforestation_data_creation.py` (43 cases) | the real Default script with its HTTP session stubbed: all five payloads, area-count carry-forward, mandatory-column guard, bad coordinates/date, farmer de-duplication, failure cascade, cached lookups, no geocoding call, the tenant payload hook, `run()` without a base URL, result order, registry/script column agreement, and the optional steps: off by default, a sheet without those columns still running, mandatory columns per selection, each step alone, `enabled_steps()` parsing; and the per-step behaviour: a missing farmer value stopping the row, a missing asset value still creating the farmer, a half-filled asset failed without any call, a missing `Project ID` still creating farmer + asset, a blank `Coordinates` / `Variety ID` / `Date of Sowing` skipping only its own step, bad values failing only their own step, and the single CA PUT carrying only the half that was supplied |
| `Internal Tests/js/group_by_fill_down.test.js` (14 checks) | batching: a farmer's rows stay in one batch when the farmer columns are blank, a farmer with more rows than the batch size is not split, the order (farmer row first) is kept, no row is lost, and a script WITHOUT `groupByFillDown` batches exactly as before |
| `Internal Tests/python/test_deforestation_batmx.py` (18 cases) | the `batmx` variant: its farmer/asset payload keys, the address mapping (district -> `administrativeAreaLevel2`, village -> `sublocalityLevel2`), `declaredArea.unit`, a blank or absent non-mandatory column sent empty without failing the row, only the formatted address being mandatory among the address columns, a blank farmer address stopping the row and a blank asset address stopping the asset only, the farmer key being the name, optional steps, registry agreement, and the COMMON FLOW section being byte-identical to Default's |
| `Internal Tests/python/test_deforestation_group_rules.py` (13 cases) | rules over EVERY registered variant, so a new tenant is checked automatically: file exists and `TENANT` matches the registry, the farmer payload always carries a non-empty `farmerCode` (= the farmer name when there is no column), the COMMON FLOW section identical to Default's, no `Tenant` output column, registry columns/mandatory columns/optional steps matching the script, every variant splitting its checks into `farmer_problems` / `asset_problems` with the mandatory columns split cleanly between them, a blank optional value never reaching the three core steps, and every variant reporting `Crop Status` + `DOS Status` |
| `Internal Tests/js/partial_status.test.js` (32 checks) | the real `evaluateRowStatus` out of `script.js`: `Partial` is neither a pass nor a fail, every other status behaves exactly as before, a script with its own `passCriteria` is untouched, the partial count is taken out of the fail count in both execution loops, the badge stays hidden for any script that never returns `Partial`, the audit record still accounts for every row, and the registry declares `Crop Status` + `DOS Status` |
| `Internal Tests/js/tenant_script_groups.test.js` (63 checks) | the real `script.js` block: group registered for both teams, every registered variant's file exists, dropdown fill + default, switching tenant switches the script file and the tenant's columns, switching back restores the group's, switching to `batmx` switches the script file and brings in its own columns (and their mandatory flags), a normal script shows no dropdown and keeps its registry filename, plus the tick boxes: unticked by default, columns added/removed as they are ticked, reset on re-selection, and no `optionalSteps` key for a normal script |

## 7. Caveats

| # | Caveat |
|---|---|
| D1 | Farmer de-duplication is **per batch**. With `batchSize` 5 and parallel batches, the same `Farmer Code` in two batches creates two farmers (or the second fails with `farmercodeexists`). Give each row its own code unless the repeated rows sit in one batch. |
| D2 | `Coordinates` is sent to the geo API as given; an invalid polygon is the API's error, not a validation error here. |
| D3 | The audit-trail record stores the group name, not the tenant. The tenant is in the output sheet. |
| D4 | Tenant columns and step filtering are applied to the shared template object and rebuilt from `__allColumns` each time; a hard page reload always starts from the registry's columns. |
| D7 | The asset API **ignores a unit on `declaredArea`** (verified on QA7 with `unit`, `unitName` and `unitSymbol`: the stored value is always `{"count": N}`). The count is read in the COMPANY's area unit, so no variant sends a unit and no variant asks for one in the sheet. Whoever fills the sheet must enter the area already in the company's area unit. |
| D8 | **Date of Sowing comes out of Excel as a serial number.** The page reads the workbook raw, so a date cell the user typed as `2026-12-01` and Excel reformatted to `01-12-26` reaches the script as `46357`. `parse_sowing_date` accepts the serial, a real date object, ISO text and day-first text (`01-12-2026`, `01-12-26`); day-first is tried before month-first, so `03-04-2026` is 3 April. |
| D12 | **`Coordinates` accepts three forms:** a GeoJSON FeatureCollection, a JSON polygon `[[[lon,lat],...]]`, and a space-separated ring `[[lon,lat lon,lat ...]]` (brackets optional) - the last is what several tenant exports produce and it is NOT valid JSON. An open ring is closed automatically. Order is lon,lat. |
| D11 | A continuation row (farmer columns empty) only works if it is in the SAME batch as the row it continues - the script sees one batch at a time. That is what the variant's `groupByColumn` + the group's `groupByFillDown` do: the page carries a blank grouping key down and never splits a group across batches, even when the group is larger than the batch size. Remove either and continuation rows start failing with "Farmer Name is missing" as soon as a farmer's rows straddle a batch boundary. |
| D10 | **`assignedTo` takes the id and nothing else.** The farmer API stores whatever `name` is sent alongside it rather than resolving the user, so sending a name puts a wrong one on the record. |
| D9 | **The variety is given by id, not by name.** There is no lookup against `/crops/details/filter` any more: `Variety ID` goes straight onto the CA as `varietyId`, and a non-numeric value fails the row before any API call. |
| D13 | **A `Partial` row is a hand-off, not a failure.** It means the farmer, asset and CA exist and something optional is missing. The page counts those rows in their own amber badge and the audit record still counts them with the failures, so `pass + fail` is every row as it always was. Filtering the results table by "failed" includes them - that is deliberate, they are the rows to act on. |
| D14 | **Setting the Date of Sowing without a variety is sent as the API takes it.** Step 5 PUTs only the halves the row supplied; if the platform refuses a sowing date on a CA with no variety, that comes back as the API's own message on `DOS Status`. Nothing is retried and the variety is never invented. |
| D15 | **A half-filled step is a Fail, not a skip.** Asset Name filled but Declared Area blank is treated as a data mistake and named, so a typo cannot quietly vanish into a `Skipped`. Only a step whose columns are ALL empty counts as "not provided". |
| D6 | Tick boxes reset to unticked whenever a script is selected. If a user downloads a template with Area Audit ticked, switches script and comes back, they must tick it again before running - otherwise the audit column in their sheet is simply ignored and the step reports `Skipped`. |
| D5 | `Share/QA_Data_Setup_Standalone.py` is the same flow as a stand-alone CLI file for sharing outside the tool. It is NOT loaded by this script and does not follow its changes. |

## 8. Change log

- 2026-12-18 - **A missing value now stops only its own step.** Validation went from one
  all-or-nothing gate per row to one per step (`row_problems`), so a sheet of thousands of CS rows
  creates everything it can instead of throwing a row away over a blank cell. New `Partial` verdict;
  `Crop/DOS Status` split into `Crop Status` + `DOS Status` (still one API call); step 5 sets
  whichever half the row supplies; tenant `tenant_problems` split into `farmer_problems` and
  `asset_problems`; on `batmx` only the formatted address stays mandatory among the address
  columns. In the tool, `evaluateRowStatus` learned a third outcome, with its own amber count and
  colour, hidden for every script that never returns it (section 1b, caveats D13-D15).
- 2026-12-18 - `Coordinates` now also accepts a space-separated ring,
  `[[lon,lat lon,lat ...]]`, which is how several tenant exports write a boundary; it was failing
  every row with "Coordinates is not valid JSON" because it is not JSON (no commas between the
  points). An open ring is closed automatically. JSON polygons and FeatureCollections are read
  exactly as before (caveat D12).
- 2026-12-18 - A row whose farmer columns are all empty now continues the farmer of the row above
  it (another asset for the same farmer), matching sheets exported from asset data. Added
  `FARMER_COLUMNS` to the tenant block and `carry_farmer_details_down` to the common flow; the page
  keeps a farmer's rows in one batch through the variant's `groupByColumn` and the new opt-in
  registry key `groupByFillDown` (caveat D11). Applies to every tenant in the group, present and
  future. Opt-in: no other script in the registry sets `groupByFillDown`, so none of them change.

- 2026-12-17 - Two corrections after looking at a created record in the app: **Village** now goes to
  `address.sublocalityLevel2`, not `address.locality` - the app labels `locality` **City**, so every
  village was showing up as the city. The app's own address form is the source: `administrativeArea
  Level1` STATE, `administrativeAreaLevel2` DISTRICT, `locality` CITY, `sublocalityLevel1` REGION,
  `sublocalityLevel2` VILLAGE. And **`assignedTo` now carries the id only** - a name sent with it is
  stored as given, so the made-up `User_<id>` was being saved on the farmer; with the id alone the
  platform fills in the real user's name (verified on QA7: id 101251 came back as '3105 user 1').

- 2026-12-17 - Three changes across the group, after a QA7 run: the **Declared Unit** column is gone
  (the API ignores a unit on `declaredArea` - caveat D7); **Date of Sowing** now accepts the Excel
  serial number a date cell really produces, which was failing every row with "is not a usable date"
  (caveat D8); and **Variety Name** became **Variety ID**, with the name lookup removed (caveat D9).
  `Variety ID` is therefore now an INPUT column and no longer an output column.

- 2026-12-17 - Fixed `batmx` failing every row with `HTTP 500: error.http.500` on Add Farmer: its
  payload had no `data` key. Confirmed against QA7 by bisecting the payload (same body plus
  `"data": {}` -> 201). The farmer `address` is required (a payload without it is a 400), so this
  tenant's mandatory Farmer Address is right. Also established that `declaredArea` takes no unit
  (caveat D7), so the unit was dropped from the `batmx` asset payload. Two group rules + tests
  added: every variant's farmer payload carries a `data` object, and no variant sends a unit on
  `declaredArea`.

- 2026-12-17 - Group rule: the farmer payload always carries `farmerCode`; a tenant with no farmer
  code column sends the farmer name (applied to `batmx`). The `Tenant` output column was removed
  from the scripts, the registry `outputColumns`/`uiMapping` and so from the results table and the
  export. New `test_deforestation_group_rules.py` enforces both over every registered variant.

- 2026-12-17 - Tenant `batmx` added (`Deforestation_Data_Creation_batmx.py`): farmer = name,
  assigned to, address(formatted/country/district/village); asset = name, belongs to, declared area,
  address; no farmer code, phone, soil or irrigation type; District/Village not mandatory
  (blank is sent as null). Payload building moved into the tenant block
  (`SHEET_COLUMNS`, `FARMER_KEY_COLUMNS`, `tenant_problems`, `build_farmer_payload`,
  `build_asset_payload`, `AREA_AUDIT_EXTRAS`, `CROPPABLE_AREA_EXTRAS`), replacing the earlier
  `TENANT_COLUMNS`/`COLUMN_TO_PAYLOAD`/`PAYLOAD_EXTRAS` hook, which could only add attributes.
  Default's behaviour and payloads are unchanged (pinned by its tests).

- 2026-12-17 - Optional steps added: `Area Audit` and `Add Crop / DOS` are tick boxes (registry key
  `optionalSteps`), unticked by default; their columns are only in the template, and only required,
  when ticked; an unticked step reports `Skipped` and never fails a row. Page sends
  `envConfig.optionalSteps`; the script reads it with `enabled_steps()`.
- 2026-12-17 - Created. `Deforestation Data Creation` registered for QA + CS with tenant `Default`
  (`Deforestation_Data_Creation_Default.py`); `tenantConfig` added to the registry; Tenant dropdown
  added to `createbulkdata.html` + `script.js` (hidden for every script without `tenantConfig`);
  two offline test suites added.
