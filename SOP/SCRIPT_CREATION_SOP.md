# Script Creation SOP (Script Management tool)

Single source of truth for how a script is defined, generated, tested and registered.
Audited against code on 2026-10-01. Files: `script_management.html`, `script_management_v2.js`,
`backend/api.js`, `Manager/script_generator.py`, `Manager/script_converter.py`,
`Manager/script_analyzer.py`, `Manager/script_reverser.py`.

> **Strict rule (PROJECT_RULES.md):** never hand-edit scripts in `Draft Scripts/` or `Converted Scripts/`.
> A bad generated script is a **tool bug** - fix the generator/converter/prompt builder, then regenerate.

---

## 1. End-to-end flow

```
Script Management page
  define steps + columns + output mapping + flags
        │  Generate Script ──► POST /api/scripts/generate ──► Manager/script_generator.py (AI source: Gemini-1/2, Claude CLI/API)
        ▼                                                     (code returned to hidden #pythonCode)
  Proceed to Test ──► POST /api/scripts/save-draft ──► Draft Scripts/<name>.py + <name>.py.meta.json (raw code)
        ▼
  Run Debug Trace ──► POST /api/scripts/test-run ──► script_converter.py ──► Converted Scripts/TEST_<ts>.py
        │                                             ──► runner_bridge.py --debug (90 s) ──► TEST file deleted
        ▼
  Register Script ✅ ──► POST /api/scripts/register ──► script_converter.py ──► Converted Scripts/<name>.py
                                                     ──► System/scripts_registry.json upsert ──► draft deleted
        ▼
  Script Dashboard ──► POST /api/scripts/update-meta (assign team QA / CS / Both)  ← required to show in dropdown
```
There is **no "Save Draft" or "Publish" button**: *Proceed to Test* saves the draft; *Register Script ✅*
publishes. `/api/scripts/publish` exists but nothing in the UI calls it (legacy).

---

## 2. Defining a script (UI)

**Fields**: Script Name, Description, User Input Columns (comma list), Output Columns, Group-by column.

**Flags** (each change rewrites the `# CONFIG:` lines in the code via `syncCodeConfigsFromUI`; editing the
code re-reads them via `syncUIFromCode`):

| Flag | Effect |
|---|---|
| Enable Parallel Processing (`isMultithreaded`) | thread count 1/2/5/10; mutually exclusive with Batch |
| Enable Batch Processing | batch size 1/5/10/20/25/50/100 (same `threadSize` select) |
| Allow > 100 (`allowLargeBatch`) | batch max 10000 instead of 100 on the bulk page |
| Allow Additional Attributes | extra Excel columns → payload `data` (see execution SOP) |
| Enable Geofencing | target location (Google Places autocomplete) |

**Team is not set here** - it lives in `window.currentTeam` and is assigned on the Script Dashboard.

**Step types** (`addStep`, script_management_v2.js ~1214):
- **API** - method, endpoint, Run Once, payload type `JSON` / `DTO_FILE` (multipart) / `QUERY` (forced for
  GET/DELETE), payload example, expected response, instructions, delay.
- **MASTER** - master type (user, farmer, soiltype, irrigationtype, closePlotReason, project, farmertag,
  assettag, plottag), input/output column, lookup path, skip-on-failure. Run method is read-only, from a map
  hardcoded in JS (user/farmer = search, others = once) - duplicated at ~1406 and ~2148, not read from db.json.
- **LOGIC** (free text), **SCRIPT** (reusable script + instructions), **GEO** (geofencing text).

**Output mapping** (`getOutputConfigFromUI`): `{ uiMapping[], excelMapping[], aiInstructions,
isDynamicUI: true, passCriteria: {column, values[]} | null }`. `uiMapping` = the columns the bulk page shows.
**Pass Criteria column** must be an exact output key (UI/Excel column name, e.g. `Status`); the grid only applies
the custom values when a result row has that exact key, otherwise it silently uses default PASS/SUCCESS/TRUE. The field
suggests mapped column names (datalist) and shows a non-blocking warning for an unmapped name; it never rewrites the
saved value and evaluation is unchanged (2026-11-27).

**Prompt** = `buildDescriptionFromSteps()` (~2095): `Script Name`, `Excel Columns`, an
`OUTPUT MAPPING CONFIGURATION:` block, then one `Step N [TYPE]:` block per step. This text is saved as
`generationPrompt` / `generation_prompt` and parsed back by `parseAndPopulateSteps` when a script is reopened
(SCRIPT steps are **not** restored).

---

## 3. Generation (`/api/scripts/generate` → `script_generator.py`)

- Node spawns `python Manager/script_generator.py` with the JSON body on stdin. **No API key is injected
  into the child env** - the generator reads its own key per provider. (Changed 2026-12-09: injecting
  `ANTHROPIC_API_KEY` made the Claude CLI provider bill API credits instead of using the subscription.)
  **5-minute hard timeout** -> process killed, HTTP 504 `{status:'error', message}`; stderr is logged and a
  short tail is returned on failure. (Added 2026-09-27 - previously the request could hang forever.)
- **IPv4 forced** at the top of `script_generator.py` (`urllib3...allowed_gai_family = AF_INET`). Kept for the
  `requests` calls in this process (Gemini); the Claude SDK uses httpx2 and is unaffected. (Added 2026-09-27.)

### 3a. AI source switch (four providers, manual only)

`PROVIDERS = ("gemini_1", "gemini_2", "claude_cli", "claude_api")`, default `gemini_1`.
Selected from the **AI Source** dropdown next to Generate Script; stored as `ai_provider` in `System/db.json`
(env `AI_PROVIDER` overrides, for one-off runs).

| Provider | Transport | Credential | Model |
|---|---|---|---|
| `gemini_1` | `_call_gemini` (REST, `requests`) | `GOOGLE_API_KEY` -> secrets `Google_Script_creation_API_1` (legacy `google_api_key`/`gemini_api_key` still read) | `gemini-flash-lite-latest` |
| `gemini_2` | `_call_gemini` | `GOOGLE_API_KEY_2` -> secrets `Google_Script_creation_API_2` | `gemini-flash-lite-latest` |
| `claude_cli` | `_call_claude_cli` (`claude -p --output-format json`) | Claude Code subscription (OAuth) | `claude-opus-5-5` |
| `claude_api` | `_call_claude` (official `anthropic` SDK, structured outputs) | `ANTHROPIC_API_KEY` -> secrets `anthropic_api_key`/`claude_api_key` | `claude-opus-5-5` |

- **There is no automatic failover.** If Gemini-1 is out of quota the generation FAILS and you pick
  Gemini-2 (or the CLI) in the dropdown. This is deliberate: what the UI says ran is always what ran.
- All four route through the single seam `_call_ai(prompt)`, used by `generate_script` **and**
  `update_script_with_ai`. Add a provider there, nowhere else.
- `claude_cli` **strips `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` from the child environment on purpose** -
  the CLI prefers an API key when present, which would bill credits instead of using the subscription.
  Timeout 240 s, under the 300 s Node cap.
- Readiness for the dropdown comes from `provider_status()`, exposed at `GET /api/config/ai-provider`;
  the dropdown writes back through `POST /api/config/ai-provider` (whitelist `AI_PROVIDERS` in `backend/api.js`;
  anything else -> 400, nothing written). A not-ready provider is still selectable but marked; the UI never
  switches on its own.
- **Keys**: no generation credential falls back to `Geocoding_api_key`, which is a **runtime** key consumed
  INSIDE generated scripts for Google location/area lookups. `getGeocodingApiKey()` in `backend/api.js` is
  separate and untouched. Guarded by `Internal Tests/python/test_generator_response_mapping.py`.
- **Contract guard**: `_validate_generated_code` rejects any reply without
  `def run(data, token, env_config)` - a truncated generation raises instead of reaching the UI.
  (Added 2026-12-09 after a provider returned a 238-char fragment.)
- **Other AI tools still use Gemini slot 1**: `script_analyzer.py`, `script_converter.py`, `script_reverser.py`
  and the runner continue to receive `getGoogleApiKey()`; only generation is switchable.

- **The UI always generates fresh** (`existing_code` is commented out) - `update_script_with_ai` is unreachable
  from the current UI.
- **Header written**: `# AI Generated - <IST>`, `# CONFIG: enableGeofencing`, `# CONFIG: allowAdditionalAttributes`,
  `# EXPECTED_INPUT_COLUMNS:`. `isMultithreaded` / `batchSize` / `groupByColumn` CONFIG lines are added by the UI.
- **Response field precedence** (`_response_mapping_rules`, both generate and update prompts): per-field path comes
  from Output Mapping > Step Instructions > Expected Response sample (sample = illustrative only, may be stale); each
  field is resolved independently (a `plotRisk` wrapper on one field is never applied to `_id`/`srPlotId`). When
  `passCriteria` is set it is passed to the AI so the script's Pass/Fail logs match the UI rule. (2026-11-27)
- **Step flow + row keys** (same block): whether a row continues to the next step follows the Step Instructions
  literally (e.g. status code 200), never an Expected Response sample or the Pass Criteria (pass criteria = UI
  result counting only). Blank Excel cells are omitted from the row dict (`sheet_to_json` without `defval`, left
  unchanged to protect existing scripts), so generated code must read with `row.get()`, never `row['Col']`. (2026-11-27)
- Output: `{"status":"success","script":...}` on stdout (no delimiter needed; parsed as last JSON).

---

## 4. Test run (`/api/scripts/test-run`)

- Converts **the editor code** (not the saved draft) with `script_converter.py` (**never** `--no-threading`),
  writes `Converted Scripts/TEST_<Date.now()>.py`, runs `runner_bridge.py ... --data <rows JSON> --debug`.
- envConfig enrichment: `apiBaseUrl` from db.json, `Geocoding_api_key`, `master_data_config` from db.json.
- 90 s timeout; TEST file deleted on timeout/error/close (also by `/execute` if a `TEST_` name is executed).
- Non-zero exit still returns 200 if `[OUTPUT_DATA_DUMP]` is present (partial success).

## 5. Register (`/api/scripts/register`) - the publish step

1. Converts the request code (`--no-threading` only when `isMultithreaded === false`).
2. File name = `name.replace(/[^a-zA-Z0-9_-]/g,'_') + '.py'` → `Converted Scripts/`.
3. **Code beats UI**: `# CONFIG:` lines override groupByColumn/batchSize/isMultithreaded/enableGeofencing/
   allowAdditionalAttributes (default batchSize 10).
4. Upserts `System/scripts_registry.json` (match on name or filename; `{...existing, ...config}`), deletes the draft.
5. **Then assign a team on the Script Dashboard** - register always sends `team: "Unassigned"` (see C3).

## 6. Converter (`script_converter.py`) - what changes in the registered file
- Wraps everything in `def run(data, token, env_config)`; user `run` → `_user_run`.
- `requests.get/post/put/delete` → `_log_get/_log_post/...` (`[API_DEBUG]` logs; payload print disabled).
- Only `# CONFIG:` and `# EXPECTED_INPUT_COLUMNS:` comments survive (`ast.unparse`) - all other comments lost.
- Injects `builtins.data_df`, Mock workbook (prints `[OUTPUT_DATA_DUMP]`), legacy-script transforms
  (read_excel → data_df, removes `exit()`, token/base_url assignments, etc.).

---

## 7. Caveats (known, verified in code)

| # | Caveat |
|---|---|
| C1 | **Sync Steps from Code** only fills the Analysis panel, not the editable steps; it unticks Parallel/Batch, so the next Proceed to Test writes `isMultithreaded = False`, `batchSize = 1`. Paste Code → reverse-engineer is what repopulates steps. |
| C2 | Generator prompt tells the AI to `import components.geofence_utils_v2` (script_generator.py ~225, ~619) but **that module does not exist** - other prompt lines say `components.geofence_utils`. Geofencing scripts can fail with ImportError. |
| C3 | **Re-registering resets team to Unassigned** (and `additionalAttributes` to `[]`) → script disappears from the bulk page dropdown until re-assigned on the dashboard. |
| C4 | **Generation now fails loudly.** No key, no API credits or any AI error raises `GenerationError`; `__main__` returns `{status: 'error', message}` and the UI shows "Generation Failed: <message>" without touching the code box or revealing Proceed. The generator never returns a heuristic/placeholder script. Guarded by `FailLoudTests` in `Internal Tests/python/test_generator_response_mapping.py`. (Changed 2026-12-08 - previously a stub was returned as `status: success` and looked like a real script.) Since 2026-12-09 this also covers a **truncated** reply: anything without `def run(data, token, env_config)` raises, naming the provider, so you can retry or switch AI source. There is no automatic failover to another provider. |
| C5 | Timeouts don't line up: generator model list × 2 × 90 s can exceed the 5-min cap (→ 504); analyze 90 s vs reverser up to 9 min; `/reverse-engineer` has no timeout. |
| C6 | Test-run's close handler can respond after the timeout already responded (no `headersSent` guard). |
| C7 | Test-run passes rows as a CLI argument (`--data`); very large test files may hit the Windows command-line limit (`/execute` uses `--data-file`). |
| C8 | `valid_token.txt` in the server's cwd silently overrides the token in every converted script (converter ~572). |
| C9 | `[Master Search]` detection never fires for UI prompts (UI writes `[MASTER]`); the always-on master-search block still instructs the import. |
| C10 | `/api/config/maps-key` returns the Gemini key to the browser. |
| C11 | `save-feedback` route is defined twice; the second is unreachable. `/upload` replies "registered" but never touches the registry. |
| C12 | Filename sanitisation differs: save-draft/register replace every non `[a-zA-Z0-9_-]` with `_`; rename/delete/content replace spaces and **drop** other chars. |

## 8. Change log (tool changes affecting creation)
- 2026-09-27 - `script_generator.py`: force IPv4 for outbound calls (fixes "Generating..." hang).
- 2026-12-09 - `/api/scripts/generate`: **four-way AI source switch** (Gemini-1, Gemini-2, Claude CLI,
  Claude API) behind the single `_call_ai` seam, with an AI Source dropdown next to Generate Script and
  `GET`/`POST /api/config/ai-provider`. Manual switching only - no automatic failover. Secrets renamed:
  `google_api_key` -> `Google_Script_creation_API_1`, new `Google_Script_creation_API_2` (old names still
  read, so existing setups keep working). Node no longer injects a key into the generator process.
  Added `_validate_generated_code` (rejects a reply with no `run()`). Prompt text and all post-processing
  unchanged, so generated scripts keep the same shape.
- 2026-12-08 - `/api/scripts/generate`: failures no longer return a heuristic stub as `status: success`;
  `GenerationError` surfaces the real reason (no key / no credits / API error) to the UI.
- 2026-12-08 - `/api/scripts/generate`: provider switched from Gemini to Claude (`claude-opus-5-5`),
  structured outputs, bounded timeout. Prompt text and all post-processing unchanged.
- 2026-09-27 - `/api/scripts/generate`: 5-minute timeout, stderr capture, spawn-error handling, single response.
- 2026-09-27 - PROJECT_RULES: strict no-manual-script-edit rule (fix the tool, regenerate).
- 2026-11-27 - `script_generator.py`: response-field precedence rules + pass criteria in prompt (RCA: PR Batch Enable wrote null Status / empty srPlotId from a stale flat Expected Response). Onboarding: Pass Criteria column suggestions + unmapped-column warning (warn-only). Existing scripts unaffected.
- 2026-11-27 - `script_generator.py`: step-flow rule (continue-to-next-step per Instructions only) and row-key rule (`row.get()`; blank Excel cells are omitted). RCA: PR Batch Enable skipped PR_Status (sample in wrong step) and crashed with KeyError 'Status'.
