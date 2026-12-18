# Script Execution SOP (bulk data page → runner)

Audited against code on 2026-10-01. Files: `createbulkdata.html`, `script.js`,
`components/executor_v2.js`, `components/login_component.js`, `backend/api.js`,
`Manager/runner_bridge.py`, `Converted Scripts/thread_utils.py`, `components/attribute_utils.py`,
`components/master_search.py`. The master flow has its own SOP (QA_DATA_SETUP_MASTER_SOP.md).

> **Legacy-execution guarantee:** changes to the shared path (`/api/scripts/execute`, `runner_bridge.py`,
> `thread_utils.py`, `script.js` execute handler, `executor_v2.js`) must be **opt-in** (default off) so every
> existing script behaves exactly as before. Example: `SKIP_INPUT_MERGE` is honoured only when a script
> defines it. Run `python "Internal Tests/run_regression.py"` - its smoke tests run a legacy script through
> the real runner.

---

## 1. Flow

```
createbulkdata.html (script.js)
  team → script → login → Excel upload → validate → (consent if > 10 rows) → Execute
        │ batches (batchSize rows, groupByColumn units never split)
        │ parallel: 5 batches at a time via ScriptExecutorV2 | sequential: one at a time
        ▼
POST /api/scripts/execute  (backend/api.js)
  envConfig.apiBaseUrl (server env map, overwrites) + Geocoding_api_key injected
  rows → temp_data/run_data_<ts>.json
  spawn: python -u Manager/runner_bridge.py --script "Converted Scripts/<file>" --data-file <tmp>
         --token <tok> --env <json> --columns <json>        (no --debug from the bulk page)
        ▼
runner_bridge.py
  load_config_and_secrets (keys, master_data_config from secrets.json → db.json, URL aliases)
  companyId auto-resolve via user-info (only if not already in env_config)
  sys.path: script dir, project root, components/, Converted Scripts/
  API interceptor on requests.Session.request (attribute injection, 429/503 retry ×3 after 30 s)
  results = module.run(data, token, env_config)
  merge input rows into results by index (unless module.SKIP_INPUT_MERGE)
  print [OUTPUT_DATA_DUMP] + ---JSON_START--- {"status":"success","data":[...]}
        ▼
api.js parses after the last ---JSON_START--- → rows (401 if any Response contains "Status: 401")
        ▼
script.js renders rows progressively → pass/fail counters → filter → Excel download → audit record
```

## 2. Bulk page details (script.js)
- **Team**: `cs_team` locks env to Prod; others default QA1 (unlocked). Only `meta-admin` sees QA Team; any other
  role or no role sees CS only (QA option hidden by default in HTML). See TRANSLATION_SOP.md §2.
- **Operation** dropdown above the workbench: Script Execution (default) | other operations (TRANSLATION_SOP.md).
  Script Execution is this flow, unchanged.
- **Script list** from `/api/scripts/custom` (registry minus system files); `Unassigned` team never listed.
- **Script groups**: a registry entry with `tenantConfig` owns one script FILE per tenant and shows a **Tenant**
  dropdown under Select Script; Execute runs `tenantScriptFilename() || template.filename`. One with
  `optionalSteps` shows tick boxes (never ticked by default); unticked steps drop their columns from the
  template/validation and go out as `envConfig.optionalSteps` (ticked keys only). Scripts declaring neither
  show nothing and keep their single filename and full column set. See DEFORESTATION_DATA_CREATION_SOP.md.
- **Selection**: `handleScriptSelection` shows description, boundary config (Generate Coordinates / Area Audit V2),
  Additional Attributes (if allowed), target location (if geofencing), V2 config, batch-size rules
  (max 100 or 10000 with allowLargeBatch; hidden when multithreaded), then `MasterFlow.refresh()`.
- **Upload**: first sheet only; `.json/.geojson` → single row `{GeoJSON_Data}`; `validateTemplate` checks
  required columns (trimmed, case-insensitive).
- **envConfig sent**: environment, tenant, apiurl, apiBaseUrl, google_api_key (""), optionalSteps (only for a
  script declaring `optionalSteps`), boundary{minLat,maxLat,
  minLong,maxLong,locationName}, targetLocation, area_size/area_unit (only when V2 config visible),
  allowAdditionalAttributes, additionalAttributes[], batchSize.
- **Routing**: `LEGACY_SCRIPTS = ['Area_Audit','Area Audit','Area_Audit.py']` (substring match) → legacy fetch
  when sequential; everything else → `ScriptExecutorV2`. Parallel mode always uses ScriptExecutorV2.
- **Errors**: legacy sequential 401 → resume alert ("Start from Row"); other legacy batch errors mark the chunk
  `Error` and continue. V2 errors abort the run (see caveats).

## 3. Backend `/api/scripts/execute`
- `console.clear()` every request; 400 if no scriptName/rows; 404 if file missing.
- Columns: registry `expected_columns`/`columns`, else `# EXPECTED_INPUT_COLUMNS:` header.
- **Does not inject `master_data_config`** - runner_bridge loads it (secrets.json first, then db.json).
  `/test-run` injects it from db.json, so test and execute can differ if both files define it.
- Non-zero exit → 500 `{error:'Script execution failed', details}`; `status:'error'` → 500.

## 4. Runner contract (what every script can rely on)
- Signature `run(data, token, env_config)`; `data` = list of row dicts; return list of row dicts.
- `env_config` keys: apiBaseUrl/apiurl/base_url, Geocoding_api_key, token, companyId/company_id,
  master_data_config, batchSize, plus page keys above.
- `builtins`: data, token, env_config, output_columns, DEBUG_MODE.
- `thread_utils.run_in_parallel(process_func, items, token=, env_config=)` - workers = `env_config['batchSize']`
  (default 1), results in input order, crash → row copy with `Status='Fail'`, `API_Response`.
- Result rows are merged `{**input_row, **result_row}` by index (output wins) unless `SKIP_INPUT_MERGE = True`.

## 5. Results, export, audit
- Dynamic UI (`outputConfig.isDynamicUI`): columns from `uiMapping[].colName`; otherwise legacy columns
  Row/Name/Code/Status/Response.
- `evaluateRowStatus`: `passCriteria` if set, else `Status` pass/success/true/passed. Counters treat
  anything not pass as fail - **except the exact value `Partial`**, which is a third outcome: the row
  was created and a step it asked for did not run. It is counted in its own amber badge
  (`#partial-stat`, hidden while the count is 0), coloured `.status-partial`, and excluded from the
  fail count. A script that never returns `Partial` is completely unaffected: the badge never shows
  and `pass + fail` is still every row. The audit record folds partial rows back into its
  `failCount` so `/api/audit/record` keeps its old meaning ("rows that did not fully pass") and the
  backend needs no change. First used by `Deforestation Data Creation`.
- Excel export `_getOrderedSheet` drops `Status`, `Response`, `Name`, `Code` (any case) **unless the script
  declares them**: input columns (`columns`), registry `outputColumns`, or `outputConfig.excelMapping[].colName`
  (read at export time, so a live-meta `outputConfig` override counts). Column order: input → declared output
  (other than Status/Response) → remaining keys (e.g. additional attributes) → declared `Status`/`Response`
  last (in declared order; one that is also an input column stays in its input position). Same helper builds the audit-trail output file.
  A script that writes `Status`/`Response` without declaring them still loses them in the export.
- Audit: `/api/audit/record` (fire-and-forget) with input file, output xlsx, consent; history via
  `/api/audit/history` (only `meta-admin` gets all teams; every other role/no role gets `cs_team` only).
  History has an Operation filter; script records have no `operation` field.

## 6. Caveats
| # | Caveat |
|---|---|
| E1 | `syncTemplateWithLiveMeta` looks up `TEMPLATES[filename stem]` but templates are keyed by registry `name` → live CONFIG/EXPECTED_INPUT_COLUMNS are ignored for ~32/35 scripts (registry values used). |
| E2 | V2 path: a 401 shows "Execution failed with status 401" (no resume row) and any 500 aborts the whole run. Only legacy sequential and the master flow handle 401 specially. |
| E3 | Parallel mode appends results in completion order - table/export can be out of input order across batches. |
| E4 | `batchSize` = rows per HTTP call **and** thread count inside `run_in_parallel`. |
| E5 | Attribute auto-injection only works inside `run_in_parallel` threads; a JSON **list** payload with attributes configured would raise. |
| E6 | Interceptor logs every request/payload whenever `allowAdditionalAttributes` is on (not only `--debug`). |
| E7 | Secrets in logs: `/execute` logs envConfig incl. `Geocoding_api_key`; token/env passed as CLI args; ExecutorV2 logs payload incl. token to the browser console. |
| E8 | `console.clear()` per request - parallel batches clear each other's server logs. |
| E9 | Script load errors happen outside runner_bridge's try → no JSON envelope → generic 500. |
| E10 | `Uploaded_File.xlsx` is resolved against the server cwd - concurrent runs can clash. |
| E11 | Group-by / GDPR UI elements referenced in script.js do not exist in the page (dead code). |
| E12 | Consent threshold uses full file row count (`> 10`), not rows after Start Row. |
| E13 | **A run is driven by the page, not the server.** Each batch is dispatched only after the previous one answers, so if the machine sleeps the run stops, and a batch already sent can create its data while its result is lost. The page therefore holds a **screen wake lock** for the length of a run (below). The lock cannot survive the tab being hidden - the browser releases it and the page takes it again on return - so a long run minimised in the background is still exposed. |
| E15 | The results filter treats a `Partial` row as "not passed", so filtering by failed rows includes them. That is deliberate - they are the rows that still need action - but it means the filter's count and the amber badge do not agree. |
| E14 | Embedded in Meta Console the iframe is as tall as its content and the OUTER page scrolls, so `position: fixed` pins to the whole embedded page, not to what the user sees. Any new dialog must be anchored the way the consent dialog is (`showConsentModal`), or it will open off screen. |

### Screen wake lock (`script.js`)

`startExecution()` calls `acquireScreenWakeLock()` and `completeExecution()` releases it, so the
screen is held awake exactly for the length of a run and a badge ("Screen kept awake") appears beside
the progress count while the lock is really held. The lock is re-taken on `visibilitychange` when the
tab comes back, but only while `window.isExecutionActive`. Everything is guarded: a browser without
`navigator.wakeLock` (Safari before 16.4) or a refused request logs and carries on - a failed lock
can never stop a run. Needs https or localhost, which both the local page and the deployed one are.

### Dialogs when the page is embedded (`showConsentModal`)

The consent dialog is centred with `position: fixed` on its own page. When the document is NOT its
own scroller - the embedded case - the overlay switches to `.anchored` (absolute, full document
height) and the box is placed just above the button that opened it, which is on screen by definition.
See caveat E14.

## 7. Change log (tool changes affecting execution)
- 2026-12-18 - `evaluateRowStatus` learned the third outcome `Partial`, with its own counter, badge
  and colour, so a script can report "created, but something optional is missing" without it
  reading as a failure. Opt-in by the status value alone; no registry key, and no existing script
  returns it. Covered by `Internal Tests/js/partial_status.test.js` (32 checks).
- 2026-12-17 - Screen wake lock held for the length of a run (caveat E13), and the bulk-execution
  consent dialog is now anchored to its trigger when the page is embedded: it was opening near the
  top of the iframe, so a user scrolled further down saw only a dimmed page (caveat E14). Covered by
  `Internal Tests/js/execution_screen_and_modal.test.js` (23 checks).
- 2026-12-17 - Tenant script groups: `script.js` reads the new registry key `tenantConfig`, fills the
  `#tenant-variant-group` dropdown in `createbulkdata.html` and sends the picked tenant's filename to
  `/api/scripts/execute`. Opt-in by that key; every existing registry entry lacks it, so selection and
  execution are unchanged for all 41 existing scripts. First group: `Deforestation Data Creation`
  (QA + CS, tenant `Default`), with `Area Audit` / `Add Crop / DOS` as unticked-by-default optional steps
  (`optionalSteps`). Tests: `Internal Tests/js/tenant_script_groups.test.js`,
  `Internal Tests/python/test_deforestation_data_creation.py`. See DEFORESTATION_DATA_CREATION_SOP.md.
- 2026-12-04 - Roles: `applyRoleBasedDropdown` → only `meta-admin` sees QA Team (was: all but csm/product);
  QA option hidden by default; `/api/audit/history` → non-admin sees `cs_team` only (was: only `meta-csm`).
  Operations dropdown added (default Script Execution). Execution path untouched. See TRANSLATION_SOP.md.
- 2026-11-04 - `script.js`: `loadCustomScripts` now puts `inputColumns`/`outputColumns` on templates and
  `_getOrderedSheet` also honours `outputConfig.excelMapping`, so declared `Status`/`Response` are exported
  again (export had returned the imported template, e.g. "Add or Update Farmer Additional Attributes").
  Export only; execution path untouched. Test: `Internal Tests/js/results_export_columns.test.js`.
  Result columns `Status`/`Response` are placed at the end of the export, after additional attributes.
- 2026-09-27 - `runner_bridge.py`: skip input/result merge when the module sets `SKIP_INPUT_MERGE` (opt-in;
  legacy scripts unaffected - verified by the smoke tests).
- 2026-09-27 - `script.js`: hooks for `MasterFlow.refresh()` (selection, team change, login, logout) and the
  Execute branch to `MasterFlow.execute()` when the master script is selected. Excel flow unchanged.
- 2026-09-27 - `Area_Audit_V2.py` (user-approved edit): company from user-info + V1 unit-master conversion,
  no acre fallback.
