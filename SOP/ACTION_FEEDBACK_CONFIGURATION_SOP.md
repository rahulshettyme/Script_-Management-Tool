# Actions Configuration SOP (admin-only operation)

Audited against code on 2026-12-28. Files: `operations/action_feedback_config/` (all four files),
`operations/operation_switcher.js` (`OPERATIONS` entry + admin-only option), `operations/routes.js` (one
`require`), `createbulkdata.html` (one `<option>` + one view container).
Reference for the screens and the Cropin APIs: `PLAN-TYPES-AND-CROP-VARIETIES-REFERENCE.md` (the Health Actions
admin tool this operation is ported from). Tests: `Internal Tests/js/operations_action_feedback_config.test.js`.

The general rules for the Operations dropdown and for roles are in [TRANSLATION_SOP.md](TRANSLATION_SOP.md)
§1–§2; this SOP only covers what is specific to this operation.

---

## 1. What it is

Dropdown entry **Actions Configuration** (`createbulkdata.html` → `#operation-select` →
`value="action_feedback_config"`). It configures **Health Actions** on a tenant:

| Screen | What it does |
|---|---|
| **Action Plan Types** | The forms a field user fills when doing an action — plan types with `planTypeAction: "ACTION"`. List (Active / Archived / All), create, archive. |
| **Action configuration** (tab) | Per variety, a matrix of SR crop stages × indicators (Germination, Crop Vigor, Crop Water Stress, Crop Nutrition) × status (Critical, Sub-Optimal). Each cell holds up to two actions. Configure one cell, bulk create from Excel, or delete all actions of the variety. |

**Crop stage rows.** The rows come from SR (`GET api/health-actions/varieties/<id>/crop-stages`), in GDD
order. SR gives each stage the day after sowing it **starts** on; a stage runs until the day before the next
one starts, so SR days `[26, 44, 76]` are shown as "Day 26 to 43 after sowing", "Day 44 to 75 after sowing"
and "Day 76 after sowing" (the **last stage has no end day**). A stage whose successor has no `days`, or
whose successor does not start later, also shows no end day. `dayRangeLabel()` in
`action_feedback_config.js` is the single place this is formatted, and the regression test calls it directly.

Crop health cards turn these actions into open tasks on a plot. Creating, archiving and deleting change **real
tenant data** — test on QA first.

## 2. Admin only (differs from Translation)

Translation is open to everyone and only its *Meta* login is admin-only. **This whole operation is admin-only.**

- `operations/operation_switcher.js`: the `OPERATIONS` entry carries `adminOnly: true`.
  `applyOptionAccess()` sets `hidden` + `disabled` on the `<option>` unless the role is `meta-admin`, and
  `selectOperation()` refuses the operation for any other role. The option is **hidden in the HTML by default**,
  so it never flashes while the role is still arriving from the portal.
- Losing the role while the operation is open switches back to Script Execution.
- `action_feedback_config_bridge.js` (inside the iframe) is the second gate: a non-admin sees the
  "Admin access only" panel, its saved session in `localStorage` is removed, and `afcForceLogout()` ends an open
  session. It also provides the **Back** button (`qaopsAfcBack()` → Script Execution).
- Local development needs `"local_role": "meta-admin"` in `System/secrets.json`.
- Gating is UI-only; real access is decided by the Cropin user that is signed in.

## 3. Login

Same shape as Translation's Cloud login, so no Keycloak redirect is needed inside the iframe:

1. Environment (QA / UAT / PROD) + tenant + username + password.
2. The tenant's SSO host comes from the multizone lookup
   (`GET /api/operations/action-feedback-config/zone/<env>/<tenant>` → `keyCloakHost`); the per-environment
   default is only a fallback.
3. `POST <sso>/auth/realms/<tenant>/protocol/openid-connect/token`
   (`grant_type=password`, `client_id`/`client_secret` = `resource_server`) → access token.
4. Session (token, expiry from the JWT `exp`, env, tenant, user) in `localStorage` under `afc_*`.
   Any 401, or a passed expiry, returns to the login screen.
5. PROD asks for confirmation at login and again before every create / delete.

## 4. Backend routes (all under `/api/operations/action-feedback-config/`)

The browser never calls Cropin farm / gallery / storage hosts directly here: everything goes through
`action_feedback_config_routes.js`, which forwards **the user's own token** and stores nothing.

| Route | Purpose |
|---|---|
| `GET /environments` | QA / UAT / PROD for the login screen |
| `GET /zone/:env/:tenant` | multizone lookup → `appHost`, `keyCloakHost` (cached; env default as fallback) |
| `GET /tenants/:env` | tenant list for the datalist (QA only; needs a token) |
| `GET POST PUT DELETE /proxy/:env/:tenant/*` | → `<appHost>/services/farm/*` |
| `GET POST PUT DELETE /gallery/:env/:tenant/*` | → `<appHost>/services/gallery/*` |
| `PUT /upload?url=<signed URL>` | PUT an image to the GCS / S3 URL the gallery handed out |
| `POST /xlsx-build` | build the bulk-create Excel template (dropdown on the Plan Type column) |
| `POST /xlsx` | read an uploaded `.xlsx` |

**Guards** (anything else is refused before a Cropin host is reached):

| Guard | Rule |
|---|---|
| Farm allowlist | only `api/plan-types`, `api/plans` (POST), `api/crops/details/filter`, `api/health-actions/varieties/<id>[/crop-stages]`, `api/health-actions/plans/<id>`, `api/plans/bulk?ids=<one id>` (DELETE), `api/plan-types/bulk/archive` (PUT). Anything else → 403, wrong method → 405. |
| Gallery allowlist | `api/attachment` only |
| Archive | body must be exactly `[one positive integer]`, and that id must be an **ACTION** plan type (checked with the v5 list) |
| Delete plan | exactly one numeric id, and `GET api/health-actions/plans/<id>` must answer 200 |
| Env / tenant | known env, tenant matches `^[a-z0-9_-]{1,64}$` |
| Upload | https and a `storage.googleapis.com` / `*.amazonaws.com` host |

So the operation can never edit or delete a normal (non Health Action) plan or plan type.

## 5. Isolation

- Nothing is shared with script execution, Translation or Execution History: no audit records are written, and
  the routes take no `audit` dependency. Executions in Execution History are unaffected.
- Switching to the operation while a script run is active is refused, as for every operation.
- The page runs in its own iframe, so its CSS and JS cannot reach the workbench.

## 6. Caveats

- **Not recorded in Execution History.** Every other operation's actions are; this one is deliberately left out
  so the history page and its Operation filter stay untouched.
- **Editing a saved action is not offered** (farm's `PUT /api/plans` makes a new version; its body is not
  confirmed). A cell that is already configured is read-only.
- A new indicator or status, unarchiving a plan type, and crop stages SR does not return all need a farm services
  change first.
- `days` on the crop-stages API needs farm services commit `5c29e74d48`; older deployments show no
  "Day N after sowing".

## Change log

| Date | Change |
|---|---|
| 2026-12-28 | Operation added (admin-only), ported from the Health Actions admin reference tool. |
| 2026-12-28 | Renamed to **Actions Configuration**; the Crop Varieties tab is now **Action configuration**; crop-stage rows show a day range ("Day 26 to 43 after sowing") instead of only the start day. |
