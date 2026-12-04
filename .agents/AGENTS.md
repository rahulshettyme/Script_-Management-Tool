# Project Rules

## Testing and Verification
- **No Automation Testing after Fixing Code:** Do not perform any browser-based or feature-level automation testing (such as using the browser subagent) after code fixes are implemented.
- **Automatic Review & Backend Testing:** Always perform a code review and run existing backend test suites automatically to verify changes.
- **Manual Verification:** Inform the user to test the feature/code changes manually. No feature automation testing is required or should be run by the agent.

## Script Failures and Modification Rules
- **Tool Updates Over Direct Script Fixes:** Any script failures or bugs in generated/converted scripts must be treated as a tool failure (e.g., in `script_generator.py`). Scripts must not be modified directly unless the user explicitly and specifically requests it.
- **Regeneration Workflow:** Always fix the underlying generator tool first, then let the user recreate/regenerate the failed script using the updated tool.

## Geocoding and API Key Rules
- **Geocoding Key Standardization:** The application must strictly use the official `Geocoding_api_key` key (loaded from `env_config.get('Geocoding_api_key')`) for all geocoding, address, and geolocation tasks.
- **GOOGLE_API_KEY Restriction:** The `GOOGLE_API_KEY` (loaded from the user's personal config/environment) is restricted ONLY for script creation/onboarding (calling Gemini API to generate scripts).
- **Backend Key Injection:** The Node.js backend must always inject `Geocoding_api_key` (obtained via `getGeocodingApiKey()`) into the `envConfig` payload before spawning or testing any Python scripts.

## SOP & Regression Rules (see PROJECT_RULES.md for the full text)
- BEFORE changing script creation, execution, movement/sync, or the QA Data Setup (Master) flow, read the matching SOP in `SOP/` (index: `SOP/README.md`).
- Look things up in the SOP first; if missing, find it in code and add it to the SOP in the same task. Update the SOP (and its change log) whenever a change alters documented behavior, and call that edit out.
- On every code change run `python "Internal Tests/run_regression.py"` (skill: `.agents/skills/regression_guard/SKILL.md` → `.claude/skills/regression-guard/SKILL.md`) and report X/X passing (existing vs new).
- Shared execution path changes must be opt-in so legacy scripts run exactly as before.
- `SOP/`, `Internal Tests/`, `.claude/`, `.agents/` are internal: tracked in git, never inside the sync-push folders (`backend/`, `System/`, `Converted Scripts/`, `components/`, `operations/`).
- Every change response lists: new files, modified files, why, testing risks, impact areas, commit message (message only - never commit/push).

## Operations Rule (see PROJECT_RULES.md)
- New features never change script execution: add them as a new entry in the Operation dropdown, with files in `operations/<name>/` and routes under `/api/operations/<name>/`.
- Roles: only `meta-admin` is admin; everyone else (or no role) is a CS user - same rule for team dropdown, history and every operation.
- `operations/` is deployed: keep it in `sync_links.py` FOLDERS and `publish_release.py` INCLUDE_PATHS.
