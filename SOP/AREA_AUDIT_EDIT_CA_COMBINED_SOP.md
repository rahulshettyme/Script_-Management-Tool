# Area Audit and Edit CA (Combined) SOP

Audited against code on 2026-10-26. Files: `Converted Scripts/Area_Audit_and_Edit_CA_Combined.py`,
`Converted Scripts/master_components/Area_Audit_CA.py`, `Converted Scripts/master_components/Add_or_update_Crop_and_DOS_to_CA.py`,
registry entry `Area_Audit_and_Edit_CA_Combined.py` (name `Area Audit and Edit CA (Combined)`, team Both).
Tests: `Internal Tests/python/test_area_audit_edit_ca_combined.py`, smoke in `Internal Tests/run_regression.py`.

---

## 1. Purpose & strict rules
Applies PR-related info from one CA export onto CAs in one run: **Area Audit CA (v1)** then
**Add or update Crop and DOS to CA**, on the same rows.

- Steps run the existing scripts as **byte-identical copies** in `Converted Scripts/master_components/`
  (shared with the QA Data Setup master; the Crop & DOS copy is the same file). **Never edit the copies or
  the standalone originals.** All adaptation lives in the combined script's glue code.
- Each copy is loaded as its own module (`combined_step_<key>`).
- Runs as a normal bulk-page Excel script (not a master flow): `isMultithreaded: true`, `batchSize: 5`.

## 2. Input (template: CA ID, CA Name, geoInfo, varietyName, sowingDate)
The export of `Get PR related info from CA` can be uploaded unchanged; its extra columns are ignored
(they are info for preparing pre-requisite data, not used by this script).
| Column | Used for |
|---|---|
| `CA ID` | both steps (`CA_ID` / `CA ID`, sent as a number; `4155003.0` → `4155003`) |
| `CA Name` | both steps (`CAName` / `CA Name`) - display/logs only |
| `geoInfo` | Area Audit `Coordinates` - must be a JSON object with `type` (FeatureCollection) |
| `varietyName` | Crop & DOS `Variety Name` (step looks the variety up by name) |
| `sowingDate` | Crop & DOS `Date of Sowing (YYYY-MM-DD)`: `2026-07-30T00:00:00.000+0000` → `2026-07-30`; the step PUTs `2026-07-30T00:00:00.000+0000` |
| `cropName`, `srCropId`, `varietySrCropId` (export only) | not in the template; ignored if present |

Registry columns are exactly these 5, all Mandatory **headers** (template check only;
blank values are allowed, see rules below).

## 3. Rules per row
| Condition | Area Audit | Crop/DOS |
|---|---|---|
| CA ID blank | Fail (no call) | Fail (no call) |
| geoInfo blank | Skipped | runs |
| geoInfo not JSON / no `type` | **Fail, step not called** (v1 would otherwise audit a random square from the boundary inputs) | runs |
| varietyName and sowingDate both blank | runs | Skipped |
| Area Audit failed | - | still runs (independent) |

Order: all Area Audits of the batch first, then all Crop/DOS updates (Crop & DOS GETs the CA after the audit,
so its full-CA PUT carries the new audit).
Status = Pass only if every step that ran is Pass and at least one ran (both Skipped → Fail,
"Nothing to apply ..."). Response lists each failing step's message, else `Success`.

## 4. Output (one row per input row; registry uiMapping in this order)
`CA ID, CA Name, Audited Area, Variety, DOS, Area Audit Status, Crop/DOS Status, Status, Response`
(`Variety`/`DOS` filled only when Crop/DOS passed). `SKIP_INPUT_MERGE = True`, so input columns
(e.g. the long `geoInfo`) are not merged into results. Logs: `[COMBINED] <step> input i/n: ...`.

## 5. Caveats
| # | Caveat |
|---|---|
| C1 | Area Audit v1 makes 3 setup GETs (user-info, company, unit-master) per batch; if any fails the whole batch's audits Fail (`Area_Audit_CA.py error: ...`), Crop/DOS still runs. |
| C2 | Variety is matched by exact (case-insensitive) name; no match falls back to the **first variety of the first crop** returned (same as master caveat Q7). `varietySrCropId` is not used. |
| C3 | `sowingDate` is cut to its date part; a non-midnight UTC value (e.g. `2026-07-29T18:30:00.000+0000`) is sent as `2026-07-29`. |
| C4 | Excel cells hold at most 32,767 characters; a very large exported geoInfo may be truncated → Area Audit Fail (invalid JSON). |
| C5 | The name contains "Area Audit", so `script.js` treats it as legacy routing (`LEGACY_SCRIPTS`) in sequential mode; it is multithreaded, so the parallel path (ScriptExecutorV2) is used and the endpoint is the same either way. |

## 6. Change log
- 2026-10-26 - Created (Area_Audit_CA copy added to `master_components/`, combined script, registry entry, tests).
- 2026-10-26 - Template trimmed to 5 columns: cropName, srCropId, varietySrCropId removed (unused).
