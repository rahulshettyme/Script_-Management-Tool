# Operations Dropdown & Translation SOP

Audited against code on 2026-12-04. Files: `operations/` (all), `createbulkdata.html` (operation bar + view),
`script.js` (`applyRoleBasedDropdown` only), `backend/api.js` (history role filter + one `require`),
`components/execution_history.js` (Operation filter). Spec of the original tool: `SOP/TRANSLATION_SPEC.md`
(TechOps Automation Console replica, incl. Appendix A/B source). Tests: `Internal Tests/js/operations_translation.test.js`.

---

## 1. Operations dropdown (rule for every new feature)
- `createbulkdata.html` → `#operation-bar` → `#operation-select`: **Script Execution** (default) | **Translation**.
- **Always opens on Script Execution** (set in JS on load, overrides browser form restore). Selection is never saved.
- Script Execution = the existing workbench (`.main-layout-grid` + `#results-section`), unchanged.
- Other operations = their own view (`#operation-view-<name>`) with an **iframe** that is loaded only on first
  selection (no external calls for users who never open it). Iframe ⇒ the operation's CSS/JS cannot affect
  the script-execution page and vice versa.
- Switching hides blocks with `.op-hidden` (never `.hidden`, which `script.js` owns).
- Switching is refused (alert) while `window.isExecutionActive` is true.
- **Rule (PROJECT_RULES.md):** a new feature for other teams is a new operation: entry in `OPERATIONS`
  (`operations/operation_switcher.js`) + view container in `createbulkdata.html` + files in `operations/<name>/`
  + backend routes under `/api/operations/<name>/...` registered in `operations/routes.js`. The script-execution
  path (`script.js` execute/render/export, executor, `/api/scripts/execute`, runner) is not touched.
- `operations/` is deployed by `sync_push.bat` (`sync_links.py` `FOLDERS`) and `publish_release.py` (`INCLUDE_PATHS`).

## 2. Roles (one rule everywhere)
Only **`meta-admin`** is admin. Any other role (`meta-csm`, `meta-product`, unknown) **or no role** = normal (CS) user.

| | Admin (`meta-admin`) | Everyone else |
|---|---|---|
| "Data needed for" (team) | CS Team + QA Team | CS Team only (QA option hidden by default in HTML; CS auto-selected when a non-admin role arrives) |
| Execution History (`/api/audit/history?role=`) | all records | `cs_team` records only |
| Translation login type | Cloud + Meta | Cloud only |

- Role source: portal iframe `postMessage({ userRoleType, userName })`; on localhost `local_role` / `local_user`
  from `System/secrets.json` via `/api/env-urls`. **Local development needs `"local_role": "meta-admin"`** to see QA/Meta.
- `QAOpsOperations.isAdmin()` (switcher) is the single source for operation iframes; falls back to `script.js`'s
  `userRoleType` if the portal message arrived before the switcher loaded.
- Gating is UI-only for Translation (Cropin calls go browser → Cropin). Real access = the user's Cropin credentials.
  The history role is a client-supplied query param (pre-existing design).

## 3. Translation operation
- Page: `operations/translation/translation.html` + `translation.js` = **exact replica** of spec Appendix A/B.
  Allowed changes only (test-enforced): favicon `../../logo.png`, Back → `qaopsTranslationBack()` (returns to Script
  Execution), scripts `translation_bridge.js` + `translation.js`, and `[QA-Ops]` history hooks.
- No backend proxy: login (Keycloak password grant), host lookup, languages, downloads, uploads go straight to
  Cropin (spec §6). Session in `localStorage` `translation_*` keys (same origin as the workbench).
- Spec quirks (§9) are kept on purpose (e.g. Meta button before "Fetch Base URL" → 401 alert + logout;
  Meta Download Template stays disabled after success; Max Retries 0 → TypeError message).
- `translation_bridge.js` (loads first):
  - non-admin + saved Meta session → session keys removed before `translation.js` restores it;
  - Meta option hidden/disabled for non-admins, re-checked on `qaops:access-changed` (same-origin message);
    access lost during a Meta session → `doLogout()`; a Meta login click by a non-admin is blocked;
  - `qaopsAuditBegin(action, {inputFile, translationId})` → `.ok(info)` / `.fail(message)` (first call wins).

## 4. Execution History for Translation
- One record per action that calls Cropin (success or failure, incl. 401). Not recorded: login/logout,
  Fetch Base URL, validation errors that never reach Cropin.
- Route: `POST /api/operations/translation/audit` (`operations/translation/translation_routes.js`), same audit
  trail (`audittrail.json` / `audittrail_local.json`) and **same file storage** (`saveAuditFile` →
  `<AUDIT_STORAGE_PATH>/<CS_Team|QA_Team>/<Inputs|Outputs>/`) as script runs.
- Validation (400): unknown action; `loginType` ≠ action mode; team not `cs_team`/`qa_team`; Meta with `cs_team`.
- Team = role (admin → `qa_team`, others → `cs_team`) ⇒ CS users see their Cloud history; Meta history is admin-only.

| action | Script column | Input file | Output file |
|---|---|---|---|
| `cloud_download_template` | Translation · Cloud · Download Translation Template | – | downloaded `.xlsx` |
| `cloud_upload_template` | Translation · Cloud · Upload Corrected Translation | uploaded file | `<file>_response.json` |
| `meta_download_template` | Translation · Meta · Download Template | – | downloaded file* |
| `meta_download_english_strings` | Translation · Meta · Download English Strings | – | downloaded file* |
| `meta_upload_google_template` | Translation · Meta · Upload Google Template | uploaded file | `<file>_response.json` (+ `translationId`) |
| `meta_download_translated` | Translation · Meta · Download to Review | – | downloaded file* (+ `translationId`) |
| `meta_upload_corrected` | Translation · Meta · Upload Review Template | uploaded file | `<file>_response.json` |

\* none when the signed URL could not be fetched (CORS → new-tab fallback).

- Record = script record shape + `operation:"translation"`, `translationAction`, `loginType`, `environment`,
  `translationId`, `errorMessage`; `passCount/failCount` = 1/0 or 0/1; `preReqChecked:false`.
- History UI: **common to all operations** - opening it from Script Execution or Translation shows the same
  records (no automatic filter). Optional manual **Operation** filter (All [default] / Script Execution /
  Translation; records without `operation` = Script Execution). Translation rows show environment,
  translation ID, error, and "Uploaded File" / "Output File" links.

## 5. Caveats
| # | Caveat |
|---|---|
| T1 | CORS: Cropin SSO/API must accept the workbench origin; otherwise login/API calls fail with a network error (no proxy by design - raise with owner). |
| T2 | Role arrives async: a non-admin check before the admin role message arrives can clear an admin's saved Meta session (re-login needed). |
| T3 | Nested iframe: downloads/alerts/new-tab fallback depend on the portal iframe's sandbox flags (same as existing Excel downloads). |
| T4 | Large files are sent base64 in JSON (body limit 500 MB, same as script audit). |
| T5 | Translation records are written read-modify-write on the same trail as scripts (same race as existing audit). |

## 6. Change log
- 2026-12-04 - Added Operations dropdown (`operations/`), Translation replica with role gating and execution
  history; one role rule (only `meta-admin` = admin) for team dropdown, history and Translation; `operations/`
  added to `sync_links.py` / `publish_release.py`.
- 2026-12-04 - History is common: removed the automatic Operation preset when opened from Translation
  (manual Operation filter kept, default All).
