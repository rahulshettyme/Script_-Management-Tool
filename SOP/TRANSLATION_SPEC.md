# CLAUDE.md — Translation Component (exact replica spec)

> **Purpose of this file:** give Claude everything needed to add the **Translation** tool from the
> *TechOps Automation Console* (`cropin_automation_techops`) into another web application as an
> **exact replica**: same screens, same layout, same colours, same texts, same API calls, same
> storage keys, same behaviour (including its current quirks).
>
> Source of truth in the original project:
> - `static/translation.html` (markup + all CSS, inline `<style>`)
> - `static/js/translation.js` (all logic)
> - Backend involvement: **none** except serving the page. Every API call goes **directly from the
>   browser to Cropin servers**. The FastAPI app only has `GET /translation → static/translation.html`.
>
> The full original source of both files is included verbatim in **Appendix A and B** at the end of
> this document. When in doubt, the appendix wins over the prose.

---

## How to use this file (for the person adding it to another project)

1. Copy this file into the other project (root or `docs/`). You don't need any other file: the HTML,
   JS and the logo are all embedded here.
2. Open that project in Claude Code.
3. Paste the prompt below. Change the parts in `<angle brackets>`, or delete those lines and Claude
   will ask you.

### Prompt to paste

```text
Read TRANSLATION_CLAUDE.md completely, including sections 0–11 and Appendix A and B.

Add this Translation page to our website as an EXACT replica of the original:
- Same UI: layout, colours, fonts, icons, labels, placeholders, button texts, status and error messages.
- Same APIs: the same URLs, headers, query parameters, request bodies and response handling as in section 6.
- Same behaviour: login (Cloud/Meta), session saved in localStorage with the same translation_* keys, 401 handling, language picker, retries, file names.
- Do NOT fix the quirks listed in section 9. Keep them as they are.
- Do NOT add any backend/proxy. All calls go from the browser to the Cropin servers.
- Use the logo from section 11 as the page favicon.

Only change what section 8 allows:
- Route / URL of the page: <e.g. /translation>
- Back button should go to: <e.g. our home page "/">
- Add a "Translation" link (Material icon "translate") in: <e.g. our main menu / tools menu>

Steps:
1. First look at how our project is built (framework, routing, where pages and static assets live, global CSS)
   and tell me your plan before writing any code.
2. Make sure our global CSS does not change the look of this page, and the page's CSS does not leak into the rest of our app.
3. After building it, check it against the acceptance checklist in section 10 and tell me which items you verified
   and which I must test manually in the browser (login with real credentials, downloads, uploads).
4. If calls to the Cropin servers fail with a CORS/network error, stop and tell me. Don't add a workaround on your own.

Ask me if anything is unclear.
```

---

## 0. Rules for Claude when implementing this

1. **Replicate exactly.** Do not redesign, restyle, rename, re-word, reorder or "improve" anything.
   Same element IDs, same labels, same placeholder texts, same button texts, same colours, same
   status/error messages, same localStorage keys, same request URLs/headers/params/bodies.
2. **Do NOT fix the known quirks listed in §9.** The owner explicitly wants identical behaviour.
3. **Stack-neutral.** If the target app is plain HTML/JS, copy Appendix A/B as-is (adjust only the
   items in §8). If it is React/Angular/Vue/etc., port it 1:1:
   - keep the same DOM structure, class names, IDs and inline styles (so CSS behaves identically);
   - scope the page CSS to the Translation route/component so it does not leak into or get
     overridden by the host app's global styles (e.g. wrap in a root container, use CSS modules /
     ViewEncapsulation / a shadow root). The page **expects** `* { box-sizing:border-box; margin:0; padding:0 }`
     and `body { font-family: Roboto; background:#f4f6f9 }` — reproduce these inside the scoped root;
   - keep all logic client-side (no new backend), same order of operations, same timing.
4. **Do not add the page to any backend proxy.** Calls go straight to Cropin hosts from the browser
   (see §7 about CORS).
5. **Never hardcode credentials.** Only the public Keycloak client `resource_server/resource_server`
   is embedded (same as the original).
6. After implementing, run through the checklist in §10.

---

## 1. What the tool does (functional overview)

A single page with two "screens":

1. **Login screen** — user picks **Login Type** (`Cloud` or `Meta`), **Environment** (`QA`, `UAT`, `PROD`),
   **Tenant Name** (Cloud only), **Username**, **Password** → gets a Keycloak access token directly
   from Cropin SSO.
2. **Operations screen** — shows a different set of API "cards" depending on login type:
   - **Cloud** (tenant-specific translations, via `fileupload-service`):
     1. *Download translation template file for specific tenant* (optional language multi-select,
        retries + interval) → downloads an `.xlsx`.
     2. *Upload corrected translation file for tenants* → multipart upload, shows JSON response.
   - **Meta** (environment-wide translations, via `/meta/api/language-translates/*`):
     0. *Meta Configuration* — enter a tenant name → resolve the base URL (web host) to use.
     1. *Download Template*
     2. *Download English Strings*
     3. *Upload Google Template* (returns an ID that auto-fills step 4)
     4. *Download to Review* (by Translation Upload ID)
     5. *Upload Review Template* (corrected translation)

Session (token, env, tenant, username, hosts, login type) is persisted in `localStorage` so a page
refresh keeps the user logged in. Any HTTP 401 forces logout with an `alert()`.

Typical Meta workflow (what users actually do):
`Login (Meta)` → `Fetch Base URL` → `Download Template` / `Download English Strings` → translate →
`Upload Google Template` (ID captured) → `Download to Review` (ID pre-filled) → correct →
`Upload Review Template`.

Typical Cloud workflow: `Login (Cloud, tenant)` → pick languages (optional) → `Download Translation
Template` → edit → `Upload File`.

---

## 2. External dependencies (loaded in `<head>`)

| What | URL | Used for |
|---|---|---|
| Roboto font | `https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&display=swap` | All text |
| Material Icons | `https://fonts.googleapis.com/icon?family=Material+Icons` | Every icon (`<span class="material-icons">name</span>`) |
| SheetJS | `https://cdn.sheetjs.com/xlsx-0.20.1/package/dist/xlsx.full.min.js` | **Loaded but not used** by translation.js. Keep it for an exact replica (harmless). |
| Favicon | `/static/images/logo.png` | Cropin logo — embedded as base64 in §11 (adjust path to host app, §8) |

Page `<title>`: `Translation — TechOps Automation Console` (em dash).

---

## 3. Design tokens & CSS (all from the inline `<style>`)

CSS variables on `:root`:

| Token | Value |
|---|---|
| `--primary-color` | `#1976d2` |
| `--primary-hover` | `#1565c0` |
| `--bg` | `#f4f6f9` |
| `--surface` | `#ffffff` |
| `--border` | `#dde3ec` |
| `--text` | `#1a1a2e` |
| `--muted` | `#6b7280` |

Key component styles (exact values are in Appendix A):

| Class | Look |
|---|---|
| `.topbar` | Sticky top bar, `#1b2a3b` background, white text, height 54px, padding 0 20px, flex space-between, shadow `0 2px 8px rgba(0,0,0,.25)`, z-index 100 |
| `.back-btn` | Transparent, 1px `rgba(255,255,255,.35)` border, radius 6px, padding 5px 12px, 0.83rem; hover bg `rgba(255,255,255,.12)` |
| `.logout-btn` | Red `#c0392b` (hover `#a93226`), white, radius 6px, padding 6px 14px, 0.83rem |
| `.session-banner` | Light blue `#e3f2fd`, bottom border `#bbdefb`, padding 8px 20px, 0.82rem, text `#1565c0` |
| `.page` | max-width 860px, centered, padding `28px 18px 60px` |
| `.card` | white, radius 12px, 1px `--border`, padding 28px 24px, shadow `0 2px 8px rgba(0,0,0,.06)` |
| `.card-title` | 1.05rem, 700, colour `#1b2a3b`, margin-bottom 20px, icon + text |
| `.field-label` | 600, 0.88rem, block, margin-bottom 5px |
| `.field-group` | flex column, gap 14px |
| `.field-row` | flex, gap 12px, children flex:1 |
| `.form-input` | full width, padding 9px 12px, border 1px `#ccc`, radius 6px, 0.88rem; focus border `--primary-color` + ring `0 0 0 2px rgba(25,118,210,.15)`; disabled bg `#f5f5f5` text `#999` |
| `.req` | red asterisk `#c0392b` |
| `.btn` | inline-flex, gap 6px, padding 9px 18px, radius 6px, 0.88rem, 500; disabled opacity .5 + not-allowed |
| `.btn-primary` | `#1976d2` bg, white; hover (when enabled): bg `#1565c0`, translateY(-1px), shadow `0 4px 10px rgba(25,118,210,.25)`. Coloured buttons set `background` **inline**, and inline style beats the `:hover` rule, so they keep their own colour on hover and only lift + get the blue shadow. Keep it that way. |
| `.parent-section` | 2px solid `#1565c0` border, radius 12px, white, shadow `0 3px 12px rgba(0,0,0,.08)` |
| `.parent-section-header` | gradient `linear-gradient(135deg,#1565c0,#0d47a1)`, white, padding 13px 20px, 1rem 700, top radii 10px |
| `.parent-section-body` | flex column, gap 16px, padding 16px |
| `.sub-section` | 1px `#dde3ec` border, radius 8px, bg `#fafbfc` |
| `.sub-section-header` | bg `#eceff1`, text `#37474f`, padding 9px 16px, 0.88rem 700, bottom border `#dde3ec` |
| `.sub-section-body` | flex column, gap 12px, padding 14px |
| `.api-section` | white, radius 7px, padding 14px 16px, 1px `#e8ecf1` border (+ inline 4px coloured left border) |
| `.api-title` | 0.95rem 700, margin-bottom 4px (inline colour) |
| `.api-path` | monospace 0.82rem, `#6b7280` on `#f1f5f9`, padding 4px 8px, radius 4px, margin-bottom 14px, break-all |
| `.status-msg` | margin-top 10px, 0.85rem 500, flex, gap 6px (colour set from JS) |
| `.spinner` | `animation: spin 1s linear infinite` (rotate 360deg) |
| `.error-msg` | margin-top 10px, 0.85rem 500, red `#c0392b` on `#fde8e8`, padding 8px 12px, radius 6px, 3px red left border |
| `.btn-green` | defined (`#2e7d32`, hover `#1b5e20`) but unused |
| `.screen` / `.screen.active` | `display:none` / `display:block` |
| `#lang-checkbox-list` scrollbar | webkit 6px; track `#f1f5f9`; thumb `#94a3b8` radius 3px; hover `#64748b` |

Per-card accent colours (left border 4px + title colour + button background):

| Card | Accent |
|---|---|
| Download Template (Meta) | `#1565c0` (button uses default primary `#1976d2`) |
| Download English Strings (Meta) | `#2980b9` |
| Upload Google Template (Meta) | `#f39c12` |
| Download to Review (Meta) | `#8e44ad` |
| Upload Review Template (Meta) | `#e67e22` |
| Cloud: Download translation template | `#1abc9c` |
| Cloud: Upload corrected translation | `#f39c12` |

No responsive breakpoints exist. Only the field rows inside the Meta upload cards use
`flex-wrap: wrap` with `min-width: 200px` children.

---

## 4. Page structure (DOM, top to bottom)

```
body
├── .topbar
│   ├── .topbar-left
│   │   ├── button.back-btn  [icon arrow_back] "Back"   → onclick: window.location.href='/'
│   │   └── .topbar-title    [icon translate, color #64b5f6] "Translation"
│   └── button#logout-btn.logout-btn [icon logout] "Logout"   (display:none until logged in) → doLogout()
├── #session-banner.session-banner (display:none until logged in)
│   ├── [icon verified_user]
│   └── span#session-info-text  "Session active" (replaced by JS)
└── .page
    ├── #screen-login.screen.active   (SCREEN 1)
    └── #screen-ops.screen            (SCREEN "3" in comments — there is no screen 2)
```

### 4.1 Login screen (`#screen-login`)

A `.card` with inline `max-width:480px; margin:0 auto;` containing:

1. `.card-title`: icon `lock_open` (colour `var(--primary-color)`) + text **Login**.
2. Tip box (inline styles: bg `#e8f4fd`, 4px left border `#1976d2`, padding 12px 16px,
   margin-bottom 20px, 0.85rem, text `#0d47a1`, radius 4px), exact text:
   > **Tip:** If you are working with templates for a *specific tenant*, use **Cloud** login. If you are
   > working with templates for the *entire environment*, use **Meta** login.
3. `.field-group` with, in order:
   | Label (all with red `*`) | Element | Options / placeholder |
   |---|---|---|
   | Login Type | `select#login-type.form-input` | `cloud` → "Cloud", `meta` → "Meta" |
   | Environment | `select#env.form-input` | `QA`, `UAT`, `PROD` (value = text) |
   | Tenant Name (wrapper `div#tenant-container`, hidden when Meta) | `input#tenant` text | "Enter tenant name" |
   | Username | `input#username` text | "Enter username" |
   | Password | `input#password` password | "Enter password" |
   - `div#login-error.error-msg` (hidden; inline margin-top 8px)
   - `button#login-btn.btn.btn-primary` (inline margin-top 4px): icon `lock_open` + **Authenticate & Proceed**

### 4.2 Operations screen (`#screen-ops`) — exact nesting (matters for spacing)

```
#screen-ops.screen
├── div.ops-grid                       (no CSS rule exists for .ops-grid → plain block)
│   ├── div.parent-section
│   │   ├── .parent-section-header  [icon translate 1.2rem] "Translation APIs"
│   │   └── .parent-section-body
│   │       └── #meta-config-section.sub-section (display:none; margin-bottom:10px) — Meta only
│   │           ├── header [settings] "Meta Configuration"
│   │           └── body → .api-section
│   │               ├── .field-row (align-items:flex-end; gap 12px)
│   │               │   ├── div(flex:1): label "Tenant Name *" + input#meta-tenant
│   │               │   │      placeholder "Enter tenant name to fetch base URL"
│   │               │   └── button#meta-config-btn.btn.btn-primary [sync] "Fetch Base URL" → fetchMetaBaseUrl()
│   │               ├── #meta-config-status.status-msg
│   │               └── #meta-config-error.error-msg (hidden)
│   └── div#meta-apis-section          (Meta only; sits directly under the blue box, no gap)
│       ├── .sub-section  [cloud_download] "Download"
│       │   ├── .api-section (border-left 4px #1565c0; margin-bottom 12px)
│       │   │   title "Download Template" (#1565c0)
│       │   │   path  "GET /meta/api/language-translates/download-template"
│       │   │   button#dl-template-btn [cloud_download] "Download Template" → doDownloadTemplate()
│       │   │   #dl-template-status, #dl-template-error
│       │   └── .api-section (border-left 4px #2980b9)
│       │       title "Download English Strings" (#2980b9)
│       │       path  "GET /meta/api/language-translates/download-english-strings"
│       │       button#dl-eng-strings-btn (bg #2980b9) [cloud_download] "Download English Strings" → doDownloadEnglishStrings()
│       │       #dl-eng-strings-status, #dl-eng-strings-error
│       ├── .sub-section (margin-top 16px) [cloud_upload] "Upload"
│       │   └── .api-section (border-left 4px #f39c12)
│       │       title "Upload Google Template" (#f39c12)
│       │       path  "POST /meta/api/language-translates/google-template"
│       │       .field-row (margin-bottom 12px; gap 16px; flex-wrap) — 3 cols, each flex:1 min-width 200px:
│       │         "Review Translation" select#ul-review: NO_REVIEW | REVIEW
│       │         "Uploaded By" input#ul-uploaded-by placeholder "Rajasekhar"
│       │         "Name" input#ul-name placeholder "SMFP-24937"
│       │       (margin-bottom 16px) "Template File" input#ul-file type=file accept=".xlsx,.xls,.csv" (padding 6px)
│       │       button#ul-template-btn (bg #f39c12) [cloud_upload] "Upload Template" → doUploadTemplate()
│       │       #ul-template-status, #ul-template-error
│       ├── .sub-section (margin-top 16px) [rate_review] "Download to Review"
│       │   └── .api-section (border-left 4px #8e44ad)
│       │       title "Download to Review" (#8e44ad)
│       │       path  "GET /meta/api/language-translates/download-translated-file"
│       │       (margin-bottom 12px; max-width 300px) "Translation Upload ID" input#dl-translated-id placeholder "e.g. 12345"
│       │       button#dl-translated-btn (bg #8e44ad) [download_for_offline] "Download File" → doDownloadTranslatedFile()
│       │       #dl-translated-status, #dl-translated-error
│       └── .sub-section (margin-top 16px) [upload_file] "Upload Review Template"
│           └── .api-section (border-left 4px #e67e22)
│               title "Upload Review Template" (#e67e22)
│               path  "POST /meta/api/language-translates/corrected-translation"
│               .field-row (3 cols as above):
│                 "File Type" input#ul-corr-filetype value "REVIEWED" placeholder "REVIEWED"
│                 "Uploaded By" input#ul-corr-uploaded-by placeholder "Rajasekhar"
│                 "Name" input#ul-corr-name placeholder "Rajaasptesting5"
│               "Corrected File" input#ul-corr-file type=file accept=".xlsx,.xls,.csv"
│               button#ul-corr-btn (bg #e67e22) [upload_file] "Upload Corrected" → doUploadCorrectedTranslation()
│               #ul-corr-status, #ul-corr-error
└── div#cloud-apis-section (display:none; Cloud only; sibling of .ops-grid, directly under it, no gap)
    ├── .sub-section [cloud_download] "Cloud APIs"
    │   └── .api-section (border-left 4px #1abc9c)
    │       title "Download translation template file for specific tenant" (#1abc9c)
    │       path  "GET /services/fileupload-service/api/language-downloads/template"
    │       Language Codes block (see §4.3)
    │       .field-row (margin-bottom 16px; max-width 450px):
    │         "Max Retries (0 to 3)" input#cloud-dl-retries type=number min 0 max 3 value 3
    │         "Retry Interval (max 30s)" input#cloud-dl-interval type=number min 1 max 30 value 5
    │       button#cloud-dl-label-btn (bg #1abc9c) [cloud_download] "Download Translation Template" → doCloudDownloadLabel()
    │       #cloud-dl-label-status, #cloud-dl-label-error
    └── .sub-section (margin-top 16px) [cloud_upload] "Cloud Upload"
        └── .api-section (border-left 4px #f39c12)
            title "Upload corrected translation file for tenants" (#f39c12)
            path  "POST /services/fileupload-service/api/language-uploads/template"
            (margin-bottom 16px) "Template File" input#cloud-ul-file type=file accept=".xlsx,.xls,.csv"
            button#cloud-ul-btn (bg #f39c12) [cloud_upload] "Upload File" → doCloudUploadTemplate()
            #cloud-ul-status, #cloud-ul-error
```

**Visual consequence to preserve:** in **Cloud** mode the blue "Translation APIs" box is shown with
an **empty body** (just the header + 16px padding), and the Cloud sub-sections render directly below it.
In **Meta** mode the blue box contains only "Meta Configuration"; the Download/Upload/Review
sub-sections render **below** the blue box (not inside it), touching it with no gap.

### 4.3 Language multi-select (Cloud download card)

```
label.field-label  "Language Codes" + span(0.75rem, normal, #6b7280, margin-left 6px)
                   "(Select if you need to download specific languages)"
div (flex, gap 12px, align flex-start)
├── div#cloud-lang-multiselect.custom-multiselect (relative, width 280px, flex-shrink 0)
│   ├── div.multiselect-header.form-input (pointer, flex space-between, white, min-height 20px) → toggleLangDropdown()
│   │   ├── span#lang-selected-text (#6b7280, ellipsis, nowrap) "Select languages..."
│   │   └── [arrow_drop_down] 1.2rem #999
│   └── div#lang-dropdown-box.multiselect-dropdown (display:none; absolute top:100% left/right 0; white;
│        border 1px #ccc; radius 6px; shadow 0 10px 25px rgba(0,0,0,0.18); z-index 9999; margin-top 4px)
│       ├── div (padding 8px; bottom border #eee)
│       │   └── input#lang-search-input.form-input placeholder "Search or type code + Enter..."
│       │        (padding 6px; 0.85rem; margin 0) onkeyup=filterLanguages() onkeydown=handleSearchKeydown(event)
│       └── div#lang-checkbox-list (max-height 200px; overflow-y scroll; padding 4px)
│            initial: <div style="padding:8px;color:#999;font-size:0.85rem;">Loading languages...</div>
└── div#cloud-lang-chips (flex wrap, gap 6px, padding-top 2px)   ← selected languages as chips
```

Each language row (created in JS):
`label.lang-cb-item` (flex, align center, padding 6px 8px, pointer, radius 4px; hover bg `#f5f5f5`)
→ `input[type=checkbox].lang-cb` (value = code, margin-right 8px, onchange = handleLangSelectionChange)
→ text node `"{name} ({code})"`.

Behaviour:
- Click header → toggles dropdown; when opening, focuses the search input.
- Click anywhere outside `#cloud-lang-multiselect` → closes dropdown.
- Typing filters rows (case-insensitive `textContent.includes`) — matching rows `display:flex`, others `none`.
- **Enter** in search: if a row with the same code (case-insensitive) exists → toggle its checkbox;
  else create a **custom** row with text `"{VAL.toUpperCase()} ({val})"`, checked, prepended to the list.
  Then clear the input and re-filter.
- On any selection change: checked rows are moved to the top (keeping the list's scrollTop),
  chips are rebuilt (each chip: bg `#e0f2fe`, colour `#0284c7`, padding 4px 8px, radius 12px,
  0.75rem, text = row text), header text becomes `"N language(s) selected"` in `#333`
  (`"1 language selected"`, `"2 languages selected"`), or back to `"Select languages..."` in `#6b7280` when none.
- A passive `wheel` listener on `#lang-dropdown-box` adds `deltaY` to the list's `scrollTop`
  (attached once, guarded by `dropBox._wheelAttached`).

---

## 5. State & storage

### 5.1 localStorage keys (exact names)

| Key | Value |
|---|---|
| `translation_token` | Keycloak access token |
| `translation_app_host` | App host base URL (no trailing `/`) — used by Cloud APIs |
| `translation_web_host` | Web host base URL — used by Meta APIs |
| `translation_env` | `QA` / `UAT` / `PROD` |
| `translation_tenant` | tenant (Cloud only; removed on Meta login) |
| `translation_username` | username |
| `translation_logintype` | `cloud` / `meta` |

Password is **not** stored.

### 5.2 In-memory variables
`token`, `appHostUrl`, `webHostUrl`, `currentTranslationId`, `isLoadingLanguages`.

### 5.3 Page load (`init`, runs immediately at script load — script tag is at end of body)
1. Prefill `#tenant` from `translation_tenant`, `#env` from `translation_env`,
   `#login-type` from `translation_logintype` (default `cloud`).
2. Attach `change` listener on `#login-type`: Meta → hide `#tenant-container`, Cloud → show. Dispatch
   it once immediately.
3. If a token is saved → restore `token/appHostUrl/webHostUrl` (empty string if missing),
   `updateSessionBanner()`, `showScreen('screen-ops')`. Else `showScreen('screen-login')`.

### 5.4 `showScreen(id)`
Toggles `.active` on `screen-login` / `screen-ops`. When showing ops: read login type from
localStorage; Meta → show `#meta-config-section` + `#meta-apis-section`, hide `#cloud-apis-section`;
Cloud → the reverse, then call `loadCloudLanguages()`.

### 5.5 Session banner (`updateSessionBanner`)
If `token` exists: show banner + Logout button; text =
```
`Logged in · ${LOGINTYPE_UPPER} · ${env}${tenant ? ' · ' + tenant : ''}${username ? ' · ' + username : ''} ${activeHost ? ' · ' + activeHost : ' (Hosts pending)'}`
```
where `activeHost` = web host for Meta, app host for Cloud. (Note the literal space before the host
part, so it reads `... · user  · https://...` / `... · user  (Hosts pending)`.) Else hide both.

### 5.6 Logout (`doLogout`)
Remove all 7 keys, null the variables, hide banner + Logout, clear `#tenant/#username/#password`,
hide login error, set login type back to `cloud` (+ dispatch change), `resetOperationsState()`,
show login screen. No server call.

### 5.7 `handle401()`
Remove all 7 keys, null token/hosts, `alert('Your session has expired (401). Please log in again.')`,
`resetOperationsState()`, `updateSessionBanner()`, show login screen. Note: does **not** clear the
login form fields.

### 5.8 `resetOperationsState()` (called after login, logout, 401)
- Language list → "Loading languages..." placeholder; chips cleared; header text reset; search
  cleared; dropdown hidden; retries → `3`; interval → `5`.
- Clear every status (`textContent=''; innerHTML=''`) and hide every error for: cloud-dl-label,
  cloud-ul, meta-config, dl-template, dl-eng-strings, ul-template, dl-translated, ul-corr.
- Clear file inputs `#cloud-ul-file`, `#ul-file`, `#ul-corr-file`; clear `#meta-tenant`,
  `#ul-uploaded-by`, `#ul-name`, `#dl-translated-id`, `#ul-corr-uploaded-by`, `#ul-corr-name`;
  `#ul-review` → `NO_REVIEW`; `#ul-corr-filetype` → `REVIEWED`.
- Re-enable buttons: `login-btn, meta-config-btn, dl-template-btn, dl-eng-strings-btn, ul-template-btn,
  dl-translated-btn, ul-corr-btn, cloud-dl-label-btn, cloud-ul-btn`.
- `currentTranslationId = null; isLoadingLanguages = false`.

---

## 6. APIs — every call, exactly

### 6.0 Host tables (hardcoded in JS)

```js
SSO_CONFIG    = { QA: 'https://v2sso-gcp.cropin.co.in',
                  UAT:'https://v2sso-uat-gcp.cropin.co.in',
                  PROD:'https://sso.sg.cropin.in' };
CONFIG_HOST   = { QA: 'https://intl-v2.cropin.co.in',
                  UAT:'https://intl-v2uat.cropin.co.in' };            // tenant config lookup (no PROD)
FALLBACK_HOST = { QA: 'https://au-v2.cropin.co.in',
                  UAT:'https://au-v2uat-gcp.cropin.co.in',
                  PROD:'https://cloud.cropin.in' };
```
Web-host fallback = `FALLBACK_HOST[env].replace('-gcp','')` (e.g. UAT → `https://au-v2uat.cropin.co.in`).

### 6.1 Login — Keycloak password grant
- **Validation first** (show in `#login-error`, no request):
  - Cloud and empty tenant → `Tenant Name is required for Cloud login.`
  - empty username or password (both `.trim()`ed) → `Username and Password are required.`
- Button → disabled, inner HTML `[hourglass_top] Authenticating…` (unicode ellipsis).
- **Request**
  - Cloud: `POST {SSO_CONFIG[env]}/auth/realms/{encodeURIComponent(tenant)}/protocol/openid-connect/token`
  - Meta:  `POST {SSO_CONFIG[env]}/auth/realms/cropin/protocol/openid-connect/token`
  - Header `Content-Type: application/x-www-form-urlencoded`
  - Body (URLSearchParams): `username, password, grant_type=password, client_id=resource_server,
    client_secret=resource_server, scope=openid`
- Non-OK → error `Auth failed: {status} {statusText}`. Missing `access_token` → `No access_token in response.`
- On success: save token, env, login type; Cloud → save tenant, Meta → remove tenant; save username.
- **Cloud host resolution:**
  - PROD → appHost = webHost = `https://cloud.cropin.in`.
  - QA/UAT → `GET {CONFIG_HOST[env]}/{encodeURIComponent(tenant)}` with headers
    `accept: application/json, text/plain, */*` and `accept-language: en-GB,en;q=0.5` (no auth).
    If OK, read JSON `appHost` / `webHost` and strip one trailing `/`. Any error is silently ignored.
  - Fallbacks if still empty: appHost = `FALLBACK_HOST[env] || FALLBACK_HOST.QA`;
    webHost = same with `-gcp` removed.
  - Save both to localStorage.
- **Meta:** appHost = webHost = `''` (saved as empty strings) — user must "Fetch Base URL" later.
- Then `resetOperationsState()`, `updateSessionBanner()`, `showScreen('screen-ops')`.
- `finally`: button re-enabled, HTML back to `[lock_open] Authenticate & Proceed`.
- On error: message in `#login-error`.

### 6.2 Meta Configuration — `fetchMetaBaseUrl()`
- Empty `#meta-tenant` → error `Please enter a tenant name.`
- Button disabled; status `Fetching config...` colour `#1565c0`.
- Same resolution as 6.1 using `env` from localStorage (PROD → cloud.cropin.in; QA/UAT →
  `GET {CONFIG_HOST[env]}/{tenant}`; fallback hosts with `console.warn`). If env has no config host
  (and is not PROD) → throws `No config host for env`.
- Saves hosts, updates banner, status `Base URL configured: {webHostUrl}` colour `#2e7d32`.
- Error → `Error fetching config: {message}`. `finally` re-enables button.

### 6.3 Shared download helpers

**`extractDownloadUrl(res)`** — reads body as text, tries JSON, and returns the first of:
1. the body itself if it is a string starting with `http` (trimmed),
2. `data.url`, 3. `data.data.url`, 4. `data.downloadUrl`,
5. `data.data` if a string starting with `http`, 6. `data.message` if a string starting with `http`;
else `null`.

**`triggerInternalDownload(downloadUrl, defaultFilename)`**
- prefix = `"{env}_"` if env saved, else `""`.
- `fetch(downloadUrl)` (no auth header) → blob → object URL → hidden `<a download>` with name
  `prefix + defaultFilename`, overridden by `prefix + filename` from `Content-Disposition`
  (regex `/filename="?([^"]+)"?/`) if present → click → revoke after 100ms.
- If the fetch fails (e.g. CORS on the signed storage URL) → `console.warn(...)` and fall back to a
  hidden `<a href=downloadUrl target=_blank download=...>` click (opens/downloads in new tab).

Base URL rule used by all Meta API functions: `urlBase = (loginType === 'meta') ? webHostUrl : appHostUrl`.
If `!token || !urlBase` → `handle401()` immediately (yes, even when only the base URL is missing — see §9).

Every API request sends `Authorization: Bearer {token}`. A `401` response → `handle401()` and stop.
Other non-OK → error `API failed: {status} {statusText}`.

Status HTML conventions (exact):
- in-progress: `<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> {text}`
- success: `<span class="material-icons" style="font-size:1rem;">check_circle</span> {text}` with colour `#2e7d32`.
- On error: status cleared, error box shows `err.message`.

### 6.4 Meta — Download Template
- `GET {urlBase}/meta/api/language-translates/download-template`, headers `Authorization`, `Accept: application/json`.
- Status colour `#1565c0`: "Requesting template URL..." → "Template URL received. Downloading internally..."
  → success "Template downloaded successfully."
- Response → `extractDownloadUrl`; none → `Could not find download URL in the API response. Check console for details.`
- File name default `translation_template.xlsx` (prefixed with env).
- Button: disabled at start; **re-enabled only in the catch block** (stays disabled after success — §9).

### 6.5 Meta — Download English Strings
- `GET {urlBase}/meta/api/language-translates/download-english-strings` (same headers).
- Status colour `#2980b9`: "Requesting english strings URL..." → "Strings URL received. Downloading internally..."
  → "English strings downloaded successfully."
- Default file name `english_strings.xlsx`. Button re-enabled in `finally`.

### 6.6 Meta — Upload Google Template
- Validation: no file → `Please select a file to upload.`; any of review/uploadedBy/name empty →
  `Please fill out all required parameters.` (labels show no `*`, but all three are required).
- Status `Uploading template...` colour `#1565c0`.
- `POST {urlBase}/meta/api/language-translates/google-template?reviewTranslation={NO_REVIEW|REVIEW}&uploadedBy={..}&name={..}`
  - headers: `Authorization`, `Accept: application/json` (no explicit Content-Type)
  - body: `FormData` with single field `file`.
- Response JSON. If `data.id` → `currentTranslationId = data.id`, status
  `<strong>Upload successful!</strong> Translation ID captured: <code>{id}</code>` (green) and
  **auto-fill `#dl-translated-id`** with the id. Else status `Upload successful, but no ID returned in response.` colour `#f39c12`.

### 6.7 Meta — Download to Review (translated file)
- Empty ID → `Please provide a Translation Upload ID.`
- Status colour `#8e44ad`: "Requesting translated file URL..." → "Template URL received. Downloading internally..."
  → "Translated Template downloaded successfully."
- `GET {urlBase}/meta/api/language-translates/download-translated-file?translationUploadId={id}`.
- Default file name `translated_template_{id}.xlsx`.

### 6.8 Meta — Upload Review Template (corrected translation)
- Validation: no file → `Please select a corrected file to upload.`; empty fileType/uploadedBy/name →
  `Please fill out all required parameters.`
- Status `Uploading corrected translation...` colour `#e67e22`.
- `POST {urlBase}/meta/api/language-translates/corrected-translation?uploadedBy={..}&fileType={..}&name={..}`
  (param order exactly: uploadedBy, fileType, name), FormData field `file`.
- Response parsed as JSON; success status `<strong>Upload successful!</strong> Corrected translation has been uploaded.`
  (green). (The "unknown format" branch is effectively unreachable because `res.ok` is true there.)

### 6.9 Cloud — Load languages (`loadCloudLanguages`, auto on entering Cloud ops screen)
- Guards: needs list element, `appHostUrl` and `token`; skips if already loading.
- `GET {appHostUrl}/services/farm/api/languages/search-all?size=5000` with `Authorization` only.
- Accepts array, or `data.content`, or `data.data`. For each item: `code = code || languageCode || langCode`,
  `name = name || languageName || code` (trimmed); skip if both empty; dedupe by lower-case (code||name);
  if code empty use `name.toLowerCase()` as code. Sort by name (`localeCompare`, base sensitivity).
- Empty → `No languages found` (#999). Error (incl. 401 — **no** handle401 here) →
  `<div style="padding: 8px; color: #e74c3c;">Failed to load languages</div>`.

### 6.10 Cloud — Download translation template file
- Guard `!token || !appHostUrl` → `handle401()`. Missing saved tenant → `Tenant name is missing. Please log in again.`
- Status colour `#1abc9c`, "Requesting translation template URL...".
- Selected codes = values of `.lang-cb:checked`, joined with `,`.
- `GET {appHostUrl}/services/fileupload-service/api/language-downloads/template?tenant={tenant}[&languageCodes=a,b,c]`
  (URLSearchParams → comma encoded as `%2C`), header `Authorization` only.
- Retry loop: `maxRetries` = int of `#cloud-dl-retries`, clamp to 0..3 (NaN → 0);
  `interval` = int of `#cloud-dl-interval`, clamp 1..30 (NaN → 1) seconds.
  `for attempt = 1..maxRetries`: attempt > 1 shows `Attempt {n}... Retrying download request...`;
  on failure (not last) shows orange-spinner `Attempt {n} failed, retrying in {s}s...` and waits;
  last failure → `Failed after {max} attempts. Last error: {msg}`. 401 → `handle401()` and return.
- **The response body is the file itself** (blob, not a URL) → "File received. Generating download..."
- File name: `{ENV}_{tenant}[_{codes with spaces removed and commas → _}].xlsx`, e.g. `QA_acme_en_hi.xlsx`.
- Success: "Translation template downloaded successfully." green. Button re-enabled in `finally`.

### 6.11 Cloud — Upload corrected translation file
- Guards as above; no file → `Please select a file to upload.`
- Status `Uploading file...` colour `#f39c12`.
- `POST {appHostUrl}/services/fileupload-service/api/language-uploads/template`, headers
  `Authorization`, `Accept: application/json`; FormData fields **`tenant`** (from localStorage) and **`file`**.
- Body read as text, JSON-parsed if possible, logged to console. Non-OK → `API failed: ...`.
- Success status HTML (exact):
  ```html
  <div style="margin-bottom: 8px; color: #2e7d32;"><strong>Upload successful!</strong> Response:</div>
  <pre style="background: #f8fafc; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 0.8rem; color: #334155; border: 1px solid #e2e8f0; margin: 0; max-height: 250px; overflow-y: auto;">{JSON.stringify(data,null,2) or raw text}</pre>
  ```

### 6.12 API summary table

| # | Mode | Method | URL | Auth | Body / params | Response used |
|---|---|---|---|---|---|---|
| 1 | both | POST | `{SSO}/auth/realms/{tenant or "cropin"}/protocol/openid-connect/token` | – | form-urlencoded password grant | `access_token` |
| 2 | both | GET | `{CONFIG_HOST}/{tenant}` (QA/UAT only) | – | – | `appHost`, `webHost` |
| 3 | Cloud | GET | `{appHost}/services/farm/api/languages/search-all?size=5000` | Bearer | – | language list |
| 4 | Cloud | GET | `{appHost}/services/fileupload-service/api/language-downloads/template?tenant=&languageCodes=` | Bearer | – | xlsx blob |
| 5 | Cloud | POST | `{appHost}/services/fileupload-service/api/language-uploads/template` | Bearer | multipart `tenant`, `file` | JSON shown |
| 6 | Meta | GET | `{webHost}/meta/api/language-translates/download-template` | Bearer | – | download URL |
| 7 | Meta | GET | `{webHost}/meta/api/language-translates/download-english-strings` | Bearer | – | download URL |
| 8 | Meta | POST | `{webHost}/meta/api/language-translates/google-template?reviewTranslation=&uploadedBy=&name=` | Bearer | multipart `file` | `id` |
| 9 | Meta | GET | `{webHost}/meta/api/language-translates/download-translated-file?translationUploadId=` | Bearer | – | download URL |
| 10 | Meta | POST | `{webHost}/meta/api/language-translates/corrected-translation?uploadedBy=&fileType=&name=` | Bearer | multipart `file` | JSON |
| 11 | Meta | GET | `{download URL from 6/7/9}` (signed file URL) | – | – | file blob |

---

## 7. Integration notes for the host application

- **No backend code is required.** Only a route that renders the page (original: `GET /translation`).
- **Entry point in the original app:** a "Translation" item in the main console's tools menu
  (`<a href="/translation">` with Material icon `translate` in `#1976d2`, hover bg `#e3f2fd`). Add an
  equivalent link/menu item in the host app.
- **CORS:** all calls are browser → Cropin. They work today from the TechOps console's origins
  (localhost:4444, ngrok, Railway/Render). If the host app's origin is not accepted by Cropin
  SSO/API CORS, requests will fail with a network error — that is an environment issue, not a code
  change to make silently; raise it with the owner (a thin pass-through proxy would be the fallback).
- **Storage collision:** the keys are prefixed `translation_` — check the host app does not already
  use these names.
- **Global functions:** the original uses inline `onclick="fnName()"` handlers with global functions.
  In a framework port, bind the same functions to the same elements instead; behaviour must match.

---

## 8. The only allowed adaptations

1. **Back button target** — original `window.location.href='/'` (TechOps home). Point it to the host
   app's home/tools page.
2. **Asset paths** — favicon `/static/images/logo.png` and script `/static/js/translation.js?v=3.2`
   → host app's equivalent paths (or bundle).
3. **Framework wrapping** (component/route/module), CSS scoping, and moving inline `onclick` to
   framework event bindings — without changing behaviour.
4. **Page `<title>`** may follow the host app convention only if the owner asks; default keep as is.

Everything else stays identical.

---

## 9. Known quirks — replicate as-is (do NOT fix)

1. Meta **Download Template** button stays **disabled after a successful download** (only re-enabled in
   `catch`); it is re-enabled by logout/login/401 via `resetOperationsState()`.
2. Cloud download with **Max Retries = 0** never makes a request; `res` is `undefined` and
   `res.blob()` throws → error shown is a JS TypeError message.
3. In Meta mode, clicking any Meta API button **before "Fetch Base URL"** (empty web host) calls
   `handle401()` → alert "Your session has expired (401)…" and logout.
4. A 401 while loading languages is **not** treated as session expiry — the list just shows
   "Failed to load languages".
5. Language list does not reload if the dropdown is reopened; it loads once per entry into the
   Cloud ops screen.
6. Labels "Review Translation / Uploaded By / Name / File Type" have no `*` but are required.
7. Session banner has a double-space before the host part.
8. SheetJS is loaded but unused; `.btn-green` and `.ops-grid` classes have no visible effect.
9. Token expiry is never checked proactively; only a 401 from an API logs the user out.
10. The HTML has two extra closing `</div>` tags at the end of `.page` (browsers ignore them).

---

## 10. Acceptance checklist

- [ ] Fresh load shows Login card centred (480px), tip box, 5 fields, button; topbar with Back + "Translation"; no Logout, no banner.
- [ ] Switching Login Type to Meta hides Tenant Name; back to Cloud shows it.
- [ ] Validation messages match §6.1 exactly.
- [ ] Cloud login (QA/UAT) calls SSO with tenant realm, then tenant config; PROD uses cloud.cropin.in.
- [ ] After login: banner text format per §5.5, Logout visible, Cloud sections visible, languages load.
- [ ] Language dropdown: search, Enter-to-toggle, Enter-to-add custom, checked-first ordering, chips, header count text, outside-click close.
- [ ] Cloud download filename `{ENV}_{tenant}[_codes].xlsx`; retries/interval clamping; retry status texts.
- [ ] Cloud upload sends multipart `tenant` + `file`; shows pretty JSON in the `<pre>` block.
- [ ] Meta login uses realm `cropin`; banner shows `(Hosts pending)` until Fetch Base URL.
- [ ] Fetch Base URL status `Base URL configured: {webHost}`; banner updates.
- [ ] Meta downloads go through `extractDownloadUrl` → blob download with `{ENV}_` prefix, new-tab fallback on CORS failure.
- [ ] Upload Google Template captures `id` and auto-fills "Translation Upload ID".
- [ ] Upload Review Template sends `uploadedBy, fileType, name` query params + `file`.
- [ ] Any 401 → alert text exact, storage cleared, back to login with operations state reset.
- [ ] Page refresh while logged in restores the ops screen for the saved login type.
- [ ] Logout clears storage + login fields, resets login type to Cloud.
- [ ] All quirks in §9 still reproduce.
- [ ] Visual check side-by-side with the original at the same window width: spacing, colours, icons, fonts identical.

---

## 11. Logo (favicon) — embedded

The page uses the Cropin logo as its browser-tab icon (`<link rel="icon" ...>`). It is a 16×16 PNG
(309 bytes), embedded here as base64 so this file is fully self-contained.

**Option 1 — recreate the image file** (recommended): decode the base64 below and save it as a PNG in
the host app's static/public assets folder (e.g. `public/images/logo.png`), then point the favicon
`<link>` at that path.

```bash
# macOS / Linux: paste the base64 string between the quotes
echo "<BASE64 BELOW>" | base64 --decode > logo.png
```

```powershell
# Windows PowerShell
[IO.File]::WriteAllBytes("logo.png", [Convert]::FromBase64String("<BASE64 BELOW>"))
```

**Option 2 — no file at all:** use the data URI directly in the favicon tag:

```html
<link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAO9JREFUOE+VU00WgiAQnjlXm+gaeg9rla3S1zV03wmCTdeK3jcBITK+YoM+/H4Hmf5cR9vuA0R2/gUPkCd/JqIITrBNgqNt+wBUdaoEQdFWUK5w4VYEG6puNLPJz5n4siBQwA4fQrmMsyCo2Q5ApxU4mpmTg842yJxaZmJTU429gHwwUy8EhXXVcl4qBAYzfUrM1FdF1eYX1eUi5dk121kXMlpkT1Gi/cja2cYXVjGBVGS0viDACwrJowRVyidQgiUCQOGCyARQTOXuS7E4KztBBz3UlR9GBX7HSUSnR7N7Md3D7/mU3dPtepjleWu9ARsUnbqT8rkDAAAAAElFTkSuQmCC">
```

Base64 (PNG, 16×16):

```text
iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAO9JREFUOE+VU00WgiAQnjlXm+gaeg9rla3S1zV03wmCTdeK3jcBITK+YoM+/H4Hmf5cR9vuA0R2/gUPkCd/JqIITrBNgqNt+wBUdaoEQdFWUK5w4VYEG6puNLPJz5n4siBQwA4fQrmMsyCo2Q5ApxU4mpmTg842yJxaZmJTU429gHwwUy8EhXXVcl4qBAYzfUrM1FdF1eYX1eUi5dk121kXMlpkT1Gi/cja2cYXVjGBVGS0viDACwrJowRVyidQgiUCQOGCyARQTOXuS7E4KztBBz3UlR9GBX7HSUSnR7N7Md3D7/mU3dPtepjleWu9ARsUnbqT8rkDAAAAAElFTkSuQmCC
```

---

## Appendix A — `static/translation.html` (verbatim, original source)

````html
<!DOCTYPE html>
<html lang="en">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Translation — TechOps Automation Console</title>
    <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&display=swap" rel="stylesheet">
    <link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet">
    <link rel="icon" href="/static/images/logo.png" type="image/png">
    <script src="https://cdn.sheetjs.com/xlsx-0.20.1/package/dist/xlsx.full.min.js"></script>
    <style>
        :root {
            --primary-color: #1976d2;
            --primary-hover: #1565c0;
            --bg: #f4f6f9;
            --surface: #ffffff;
            --border: #dde3ec;
            --text: #1a1a2e;
            --muted: #6b7280;
        }

        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }

        body {
            font-family: 'Roboto', sans-serif;
            background: var(--bg);
            color: var(--text);
            min-height: 100vh;
        }

        /* ── Top bar ── */
        .topbar {
            background: #1b2a3b;
            color: #fff;
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 0 20px;
            height: 54px;
            position: sticky;
            top: 0;
            z-index: 100;
            box-shadow: 0 2px 8px rgba(0, 0, 0, .25);
        }

        .topbar-left {
            display: flex;
            align-items: center;
            gap: 10px;
        }

        .topbar-title {
            font-size: 1.05rem;
            font-weight: 600;
            display: flex;
            align-items: center;
            gap: 6px;
        }

        .back-btn {
            background: none;
            border: 1px solid rgba(255, 255, 255, .35);
            color: #fff;
            border-radius: 6px;
            padding: 5px 12px;
            font-size: 0.83rem;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 4px;
            transition: background .15s;
        }

        .back-btn:hover {
            background: rgba(255, 255, 255, .12);
        }

        .logout-btn {
            background: #c0392b;
            border: none;
            color: #fff;
            border-radius: 6px;
            padding: 6px 14px;
            font-size: 0.83rem;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 4px;
            transition: background .15s;
        }

        .logout-btn:hover {
            background: #a93226;
        }

        /* ── Session banner ── */
        .session-banner {
            background: #e3f2fd;
            border-bottom: 1px solid #bbdefb;
            padding: 8px 20px;
            font-size: 0.82rem;
            color: #1565c0;
            display: flex;
            align-items: center;
            gap: 8px;
        }

        /* ── Page wrapper ── */
        .page {
            max-width: 860px;
            margin: 0 auto;
            padding: 28px 18px 60px;
        }

        /* ── Cards / screens ── */
        .card {
            background: var(--surface);
            border-radius: 12px;
            border: 1px solid var(--border);
            padding: 28px 24px;
            box-shadow: 0 2px 8px rgba(0, 0, 0, .06);
        }

        .card-title {
            font-size: 1.05rem;
            font-weight: 700;
            margin-bottom: 20px;
            display: flex;
            align-items: center;
            gap: 8px;
            color: #1b2a3b;
        }

        /* ── Form helpers ── */
        label.field-label {
            font-weight: 600;
            font-size: 0.88rem;
            display: block;
            margin-bottom: 5px;
        }

        .field-group {
            display: flex;
            flex-direction: column;
            gap: 14px;
        }

        .field-row {
            display: flex;
            gap: 12px;
        }

        .field-row>div {
            flex: 1;
        }

        .form-input {
            width: 100%;
            padding: 9px 12px;
            border: 1px solid #ccc;
            border-radius: 6px;
            font-size: 0.88rem;
            font-family: inherit;
            background: #fff;
            color: #222;
            transition: border-color .2s;
        }

        .form-input:focus {
            outline: none;
            border-color: var(--primary-color);
            box-shadow: 0 0 0 2px rgba(25, 118, 210, .15);
        }

        .form-input:disabled {
            background: #f5f5f5;
            color: #999;
        }

        .req {
            color: #c0392b;
        }

        /* ── Buttons ── */
        .btn {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 9px 18px;
            border-radius: 6px;
            border: none;
            font-size: 0.88rem;
            font-weight: 500;
            cursor: pointer;
            font-family: inherit;
            transition: background .15s, transform .1s, box-shadow .15s;
        }

        .btn:disabled {
            opacity: .5;
            cursor: not-allowed;
            transform: none !important;
        }

        .btn-primary {
            background: var(--primary-color);
            color: #fff;
        }

        .btn-primary:hover:not(:disabled) {
            background: var(--primary-hover);
            transform: translateY(-1px);
            box-shadow: 0 4px 10px rgba(25, 118, 210, .25);
        }

        /* ── Parent section ── */
        .parent-section {
            border: 2px solid #1565c0;
            border-radius: 12px;
            overflow: visible;
            background: var(--surface);
            box-shadow: 0 3px 12px rgba(0, 0, 0, .08);
        }

        .parent-section-header {
            background: linear-gradient(135deg, #1565c0, #0d47a1);
            color: #fff;
            padding: 13px 20px;
            font-size: 1rem;
            font-weight: 700;
            display: flex;
            align-items: center;
            gap: 10px;
            letter-spacing: .01em;
            border-top-left-radius: 10px;
            border-top-right-radius: 10px;
        }

        .parent-section-body {
            display: flex;
            flex-direction: column;
            gap: 16px;
            padding: 16px;
        }

        /* ── Sub-section ── */
        .sub-section {
            border: 1px solid #dde3ec;
            border-radius: 8px;
            overflow: visible;
            background: #fafbfc;
        }

        .sub-section-header {
            background: #eceff1;
            color: #37474f;
            padding: 9px 16px;
            font-size: 0.88rem;
            font-weight: 700;
            display: flex;
            align-items: center;
            gap: 8px;
            border-bottom: 1px solid #dde3ec;
        }

        .sub-section-body {
            display: flex;
            flex-direction: column;
            gap: 12px;
            padding: 14px;
        }

        /* ── API card inside a section ── */
        .api-section {
            background: #fff;
            border-radius: 7px;
            padding: 14px 16px;
            border: 1px solid #e8ecf1;
        }

        .api-title {
            font-size: 0.95rem;
            font-weight: 700;
            margin-bottom: 4px;
        }

        .api-path {
            font-family: monospace;
            font-size: 0.82rem;
            color: #6b7280;
            background: #f1f5f9;
            padding: 4px 8px;
            border-radius: 4px;
            margin-bottom: 14px;
            word-break: break-all;
        }

        .status-msg {
            margin-top: 10px;
            font-size: 0.85rem;
            font-weight: 500;
            display: flex;
            align-items: center;
            gap: 6px;
        }

        @keyframes spin {
            100% {
                transform: rotate(360deg);
            }
        }

        .spinner {
            animation: spin 1s linear infinite;
        }

        .error-msg {
            margin-top: 10px;
            font-size: 0.85rem;
            color: #c0392b;
            font-weight: 500;
            background: #fde8e8;
            padding: 8px 12px;
            border-radius: 6px;
            border-left: 3px solid #c0392b;
        }

        .btn-green {
            background: #2e7d32;
            color: #fff;
        }

        .btn-green:hover:not(:disabled) {
            background: #1b5e20;
        }

        .screen {
            display: none;
        }

        .screen.active {
            display: block;
        }

        /* Custom scrollbar for language dropdown */
        #lang-checkbox-list::-webkit-scrollbar {
            width: 6px;
        }

        #lang-checkbox-list::-webkit-scrollbar-track {
            background: #f1f5f9;
        }

        #lang-checkbox-list::-webkit-scrollbar-thumb {
            background: #94a3b8;
            border-radius: 3px;
        }

        #lang-checkbox-list::-webkit-scrollbar-thumb:hover {
            background: #64748b;
        }
    </style>
</head>

<body>

    <!-- Top bar -->
    <div class="topbar">
        <div class="topbar-left">
            <button class="back-btn" onclick="window.location.href='/'">
                <span class="material-icons" style="font-size:1rem;">arrow_back</span> Back
            </button>
            <div class="topbar-title">
                <span class="material-icons" style="color:#64b5f6;">translate</span>
                Translation
            </div>
        </div>
        <button class="logout-btn" id="logout-btn" style="display:none;" onclick="doLogout()">
            <span class="material-icons" style="font-size:1rem;">logout</span> Logout
        </button>
    </div>

    <!-- Session banner (shown when logged in) -->
    <div class="session-banner" id="session-banner" style="display:none;">
        <span class="material-icons" style="font-size:1rem;">verified_user</span>
        <span id="session-info-text">Session active</span>
    </div>

    <div class="page">

        <!-- ── SCREEN 1: Login ── -->
        <div class="screen active" id="screen-login">
            <div class="card" style="max-width:480px;margin:0 auto;">
                <div class="card-title">
                    <span class="material-icons" style="color:var(--primary-color);">lock_open</span>
                    Login
                </div>

                <div
                    style="background: #e8f4fd; border-left: 4px solid #1976d2; padding: 12px 16px; margin-bottom: 20px; font-size: 0.85rem; color: #0d47a1; border-radius: 4px;">
                    <strong>Tip:</strong> If you are working with templates for a <em>specific tenant</em>, use
                    <strong>Cloud</strong> login. If you are working with templates for the <em>entire environment</em>,
                    use <strong>Meta</strong> login.
                </div>
                <div class="field-group">
                    <div>
                        <label class="field-label">Login Type <span class="req">*</span></label>
                        <select id="login-type" class="form-input">
                            <option value="cloud">Cloud</option>
                            <option value="meta">Meta</option>
                        </select>
                    </div>
                    <div>
                        <label class="field-label">Environment <span class="req">*</span></label>
                        <select id="env" class="form-input">
                            <option value="QA">QA</option>
                            <option value="UAT">UAT</option>
                            <option value="PROD">PROD</option>
                        </select>
                    </div>
                    <div id="tenant-container">
                        <label class="field-label">Tenant Name <span class="req">*</span></label>
                        <input type="text" id="tenant" class="form-input" placeholder="Enter tenant name">
                    </div>
                    <div>
                        <label class="field-label">Username <span class="req">*</span></label>
                        <input type="text" id="username" class="form-input" placeholder="Enter username">
                    </div>
                    <div>
                        <label class="field-label">Password <span class="req">*</span></label>
                        <input type="password" id="password" class="form-input" placeholder="Enter password">
                    </div>
                    <div id="login-error" class="error-msg"
                        style="display:none; color: #c0392b; font-size: 0.85rem; margin-top: 8px;"></div>
                    <button class="btn btn-primary" id="login-btn" onclick="doLogin()" style="margin-top:4px;">
                        <span class="material-icons" style="font-size:1rem;">lock_open</span>
                        Authenticate & Proceed
                    </button>
                </div>
            </div>
        </div>

        <!-- ── SCREEN 3: Operations ── -->
        <div class="screen" id="screen-ops">
            <div class="ops-grid">

                <div class="parent-section">
                    <div class="parent-section-header">
                        <span class="material-icons" style="font-size:1.2rem;">translate</span>
                        Translation APIs
                    </div>
                    <div class="parent-section-body">
                        <!-- ── Config sub-section (Meta only) ── -->
                        <div class="sub-section" id="meta-config-section" style="display:none; margin-bottom: 10px;">
                            <div class="sub-section-header">
                                <span class="material-icons" style="font-size:1rem;">settings</span>
                                Meta Configuration
                            </div>
                            <div class="sub-section-body">
                                <div class="api-section">
                                    <div class="field-row" style="align-items:flex-end; gap: 12px; display: flex;">
                                        <div style="flex:1;">
                                            <label class="field-label">Tenant Name <span class="req">*</span></label>
                                            <input type="text" id="meta-tenant" class="form-input"
                                                placeholder="Enter tenant name to fetch base URL">
                                        </div>
                                        <button class="btn btn-primary" id="meta-config-btn"
                                            onclick="fetchMetaBaseUrl()">
                                            <span class="material-icons" style="font-size:1rem;">sync</span>
                                            Fetch Base URL
                                        </button>
                                    </div>
                                    <div id="meta-config-status" class="status-msg"></div>
                                    <div id="meta-config-error" class="error-msg" style="display:none;"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <div id="meta-apis-section">
                    <!-- ── Download sub-section ── -->
                    <div class="sub-section">
                        <div class="sub-section-header">
                            <span class="material-icons" style="font-size:1rem;">cloud_download</span>
                            Download
                        </div>
                        <div class="sub-section-body">
                            <!-- API 1: Download Template -->
                            <div class="api-section" style="border-left:4px solid #1565c0; margin-bottom: 12px;">
                                <div class="api-title" style="color:#1565c0;">Download Template</div>
                                <div class="api-path">GET /meta/api/language-translates/download-template</div>
                                <button class="btn btn-primary" id="dl-template-btn" onclick="doDownloadTemplate()">
                                    <span class="material-icons" style="font-size:1rem;">cloud_download</span>
                                    Download Template
                                </button>
                                <div id="dl-template-status" class="status-msg"></div>
                                <div id="dl-template-error" class="error-msg" style="display:none;"></div>
                            </div>

                            <!-- API 2: Download English Strings -->
                            <div class="api-section" style="border-left:4px solid #2980b9;">
                                <div class="api-title" style="color:#2980b9;">Download English Strings</div>
                                <div class="api-path">GET /meta/api/language-translates/download-english-strings</div>
                                <button class="btn btn-primary" id="dl-eng-strings-btn"
                                    onclick="doDownloadEnglishStrings()" style="background: #2980b9;">
                                    <span class="material-icons" style="font-size:1rem;">cloud_download</span>
                                    Download English Strings
                                </button>
                                <div id="dl-eng-strings-status" class="status-msg"></div>
                                <div id="dl-eng-strings-error" class="error-msg" style="display:none;"></div>
                            </div>
                        </div>
                    </div>

                    <!-- ── Upload sub-section ── -->
                    <div class="sub-section" style="margin-top: 16px;">
                        <div class="sub-section-header">
                            <span class="material-icons" style="font-size:1rem;">cloud_upload</span>
                            Upload
                        </div>
                        <div class="sub-section-body">
                            <!-- API 2: Upload Template -->
                            <div class="api-section" style="border-left:4px solid #f39c12;">
                                <div class="api-title" style="color:#f39c12;">Upload Google Template</div>
                                <div class="api-path">POST /meta/api/language-translates/google-template</div>

                                <div class="field-row" style="margin-bottom: 12px; gap: 16px; flex-wrap: wrap;">
                                    <div style="flex:1; min-width: 200px;">
                                        <label class="field-label">Review Translation</label>
                                        <select id="ul-review" class="form-input">
                                            <option value="NO_REVIEW">NO_REVIEW</option>
                                            <option value="REVIEW">REVIEW</option>
                                        </select>
                                    </div>
                                    <div style="flex:1; min-width: 200px;">
                                        <label class="field-label">Uploaded By</label>
                                        <input type="text" id="ul-uploaded-by" class="form-input"
                                            placeholder="Rajasekhar">
                                    </div>
                                    <div style="flex:1; min-width: 200px;">
                                        <label class="field-label">Name</label>
                                        <input type="text" id="ul-name" class="form-input" placeholder="SMFP-24937">
                                    </div>
                                </div>
                                <div style="margin-bottom: 16px;">
                                    <label class="field-label">Template File</label>
                                    <input type="file" id="ul-file" class="form-input" accept=".xlsx,.xls,.csv"
                                        style="padding: 6px;">
                                </div>

                                <button class="btn btn-primary" id="ul-template-btn" onclick="doUploadTemplate()"
                                    style="background: #f39c12;">
                                    <span class="material-icons" style="font-size:1rem;">cloud_upload</span>
                                    Upload Template
                                </button>
                                <div id="ul-template-status" class="status-msg"></div>
                                <div id="ul-template-error" class="error-msg" style="display:none;"></div>
                            </div>
                        </div>
                    </div>

                    <!-- ── Download to Review sub-section ── -->
                    <div class="sub-section" style="margin-top: 16px;">
                        <div class="sub-section-header">
                            <span class="material-icons" style="font-size:1rem;">rate_review</span>
                            Download to Review
                        </div>
                        <div class="sub-section-body">
                            <!-- API 3: Download Translated File -->
                            <div class="api-section" style="border-left:4px solid #8e44ad;">
                                <div class="api-title" style="color:#8e44ad;">Download to Review</div>
                                <div class="api-path">GET /meta/api/language-translates/download-translated-file</div>

                                <div style="margin-bottom: 12px; max-width: 300px;">
                                    <label class="field-label">Translation Upload ID</label>
                                    <input type="text" id="dl-translated-id" class="form-input"
                                        placeholder="e.g. 12345">
                                </div>

                                <button class="btn btn-primary" id="dl-translated-btn"
                                    onclick="doDownloadTranslatedFile()" style="background: #8e44ad;">
                                    <span class="material-icons" style="font-size:1rem;">download_for_offline</span>
                                    Download File
                                </button>
                                <div id="dl-translated-status" class="status-msg"></div>
                                <div id="dl-translated-error" class="error-msg" style="display:none;"></div>
                            </div>
                        </div>
                    </div>

                    <!-- ── Upload Review Template sub-section ── -->
                    <div class="sub-section" style="margin-top: 16px;">
                        <div class="sub-section-header">
                            <span class="material-icons" style="font-size:1rem;">upload_file</span>
                            Upload Review Template
                        </div>
                        <div class="sub-section-body">
                            <!-- API 4: Upload Corrected Template -->
                            <div class="api-section" style="border-left:4px solid #e67e22;">
                                <div class="api-title" style="color:#e67e22;">Upload Review Template</div>
                                <div class="api-path">POST /meta/api/language-translates/corrected-translation</div>

                                <div class="field-row" style="margin-bottom: 12px; gap: 16px; flex-wrap: wrap;">
                                    <div style="flex:1; min-width: 200px;">
                                        <label class="field-label">File Type</label>
                                        <input type="text" id="ul-corr-filetype" class="form-input"
                                            placeholder="REVIEWED" value="REVIEWED">
                                    </div>
                                    <div style="flex:1; min-width: 200px;">
                                        <label class="field-label">Uploaded By</label>
                                        <input type="text" id="ul-corr-uploaded-by" class="form-input"
                                            placeholder="Rajasekhar">
                                    </div>
                                    <div style="flex:1; min-width: 200px;">
                                        <label class="field-label">Name</label>
                                        <input type="text" id="ul-corr-name" class="form-input"
                                            placeholder="Rajaasptesting5">
                                    </div>
                                </div>
                                <div style="margin-bottom: 16px;">
                                    <label class="field-label">Corrected File</label>
                                    <input type="file" id="ul-corr-file" class="form-input" accept=".xlsx,.xls,.csv"
                                        style="padding: 6px;">
                                </div>

                                <button class="btn btn-primary" id="ul-corr-btn"
                                    onclick="doUploadCorrectedTranslation()" style="background: #e67e22;">
                                    <span class="material-icons" style="font-size:1rem;">upload_file</span>
                                    Upload Corrected
                                </button>
                                <div id="ul-corr-status" class="status-msg"></div>
                                <div id="ul-corr-error" class="error-msg" style="display:none;"></div>
                            </div>
                        </div>
                    </div>
                </div>
            </div> <!-- /meta-apis-section -->

            <div id="cloud-apis-section" style="display:none;">
                <!-- ── Cloud Download sub-section ── -->
                <div class="sub-section">
                    <div class="sub-section-header">
                        <span class="material-icons" style="font-size:1rem;">cloud_download</span>
                        Cloud APIs
                    </div>
                    <div class="sub-section-body">
                        <!-- Cloud API 1: Download translation template file -->
                        <div class="api-section" style="border-left:4px solid #1abc9c;">
                            <div class="api-title" style="color:#1abc9c;">Download translation template file for
                                specific tenant</div>
                            <div class="api-path">GET /services/fileupload-service/api/language-downloads/template</div>

                            <div style="margin-bottom: 12px; max-width: 100%;">
                                <label class="field-label">
                                    Language Codes
                                    <span
                                        style="font-size: 0.75rem; font-weight: normal; color: #6b7280; margin-left: 6px;">(Select
                                        if you need to download specific languages)</span>
                                </label>
                                <div style="display: flex; gap: 12px; align-items: flex-start;">
                                    <div class="custom-multiselect" id="cloud-lang-multiselect"
                                        style="position: relative; width: 280px; flex-shrink: 0;">
                                        <div class="multiselect-header form-input" onclick="toggleLangDropdown()"
                                            style="cursor: pointer; display: flex; justify-content: space-between; align-items: center; background: #fff; min-height: 20px;">
                                            <span id="lang-selected-text"
                                                style="color: #6b7280; text-overflow: ellipsis; white-space: nowrap; overflow: hidden;">Select
                                                languages...</span>
                                            <span class="material-icons"
                                                style="font-size: 1.2rem; color: #999;">arrow_drop_down</span>
                                        </div>

                                        <div class="multiselect-dropdown" id="lang-dropdown-box"
                                            style="display: none; position: absolute; top: 100%; left: 0; right: 0; background: white; border: 1px solid #ccc; border-radius: 6px; box-shadow: 0 10px 25px rgba(0,0,0,0.18); z-index: 9999; margin-top: 4px;">
                                            <div style="padding: 8px; border-bottom: 1px solid #eee;">
                                                <input type="text" id="lang-search-input" class="form-input"
                                                    placeholder="Search or type code + Enter..."
                                                    onkeyup="filterLanguages()" onkeydown="handleSearchKeydown(event)"
                                                    style="width: 100%; box-sizing: border-box; margin: 0; padding: 6px; font-size: 0.85rem;">
                                            </div>
                                            <div id="lang-checkbox-list"
                                                style="max-height: 200px; overflow-y: scroll; padding: 4px;">
                                                <div style="padding: 8px; color: #999; font-size: 0.85rem;">Loading
                                                    languages...</div>
                                            </div>
                                        </div>
                                    </div>
                                    <div id="cloud-lang-chips"
                                        style="display: flex; flex-wrap: wrap; gap: 6px; padding-top: 2px;"></div>
                                </div>
                            </div>

                            <div class="field-row" style="margin-bottom: 16px; max-width: 450px;">
                                <div>
                                    <label class="field-label">Max Retries (0 to 3)</label>
                                    <input type="number" id="cloud-dl-retries" class="form-input" min="0" max="3"
                                        value="3">
                                </div>
                                <div>
                                    <label class="field-label">Retry Interval (max 30s)</label>
                                    <input type="number" id="cloud-dl-interval" class="form-input" min="1" max="30"
                                        value="5">
                                </div>
                            </div>

                            <button class="btn btn-primary" id="cloud-dl-label-btn" onclick="doCloudDownloadLabel()"
                                style="background: #1abc9c;">
                                <span class="material-icons" style="font-size:1rem;">cloud_download</span>
                                Download Translation Template
                            </button>
                            <div id="cloud-dl-label-status" class="status-msg"></div>
                            <div id="cloud-dl-label-error" class="error-msg" style="display:none;"></div>
                        </div>
                    </div>
                </div>

                <!-- ── Cloud Upload sub-section ── -->
                <div class="sub-section" style="margin-top: 16px;">
                    <div class="sub-section-header">
                        <span class="material-icons" style="font-size:1rem;">cloud_upload</span>
                        Cloud Upload
                    </div>
                    <div class="sub-section-body">
                        <!-- Cloud API 2: Upload Template -->
                        <div class="api-section" style="border-left:4px solid #f39c12;">
                            <div class="api-title" style="color:#f39c12;">Upload corrected translation file for tenants
                            </div>
                            <div class="api-path">POST /services/fileupload-service/api/language-uploads/template</div>

                            <div style="margin-bottom: 16px;">
                                <label class="field-label">Template File</label>
                                <input type="file" id="cloud-ul-file" class="form-input" accept=".xlsx,.xls,.csv"
                                    style="padding: 6px;">
                            </div>

                            <button class="btn btn-primary" id="cloud-ul-btn" onclick="doCloudUploadTemplate()"
                                style="background: #f39c12;">
                                <span class="material-icons" style="font-size:1rem;">cloud_upload</span>
                                Upload File
                            </button>
                            <div id="cloud-ul-status" class="status-msg"></div>
                            <div id="cloud-ul-error" class="error-msg" style="display:none;"></div>
                        </div>
                    </div>
                </div>
            </div> <!-- /cloud-apis-section -->

        </div>
    </div><!-- /ops-grid -->
    </div><!-- /screen-ops -->

    </div><!-- /page -->

    <script src="/static/js/translation.js?v=3.2"></script>
</body>

</html>
````

## Appendix B — `static/js/translation.js` (verbatim, original source)

````javascript
// ── Translation page JS ──────────────────────────────────────────────────
// Persists token + baseUrl in localStorage so page refresh keeps the session.
// 401 from any API call forces re-login.

const LS_TOKEN = 'translation_token';
const LS_APP_HOST = 'translation_app_host';
const LS_WEB_HOST = 'translation_web_host';
const LS_ENV = 'translation_env';
const LS_TENANT = 'translation_tenant';
const LS_USERNAME = 'translation_username';

const SSO_CONFIG = {
    QA: 'https://v2sso-gcp.cropin.co.in',
    UAT: 'https://v2sso-uat-gcp.cropin.co.in',
    PROD: 'https://sso.sg.cropin.in'
};

const LS_LOGINTYPE = 'translation_logintype';

// ── runtime state ──
let token = null;
let appHostUrl = null;
let webHostUrl = null;
let currentTranslationId = null;

// ── Download Helpers ──
async function extractDownloadUrl(res) {
    const textStr = await res.text();
    let data;
    try { data = JSON.parse(textStr); } catch (e) { data = textStr; }

    if (typeof data === 'string' && data.startsWith('http')) return data.trim();
    if (data && data.url) return data.url;
    if (data && data.data && data.data.url) return data.data.url;
    if (data && data.downloadUrl) return data.downloadUrl;
    if (data && data.data && typeof data.data === 'string' && data.data.startsWith('http')) return data.data;
    if (data && data.message && typeof data.message === 'string' && data.message.startsWith('http')) return data.message;
    return null;
}

async function triggerInternalDownload(downloadUrl, defaultFilename) {
    const env = localStorage.getItem(LS_ENV) || '';
    const prefix = env ? `${env}_` : '';

    try {
        const fileRes = await fetch(downloadUrl);
        if (!fileRes.ok) throw new Error(`Status ${fileRes.status}`);

        const blob = await fileRes.blob();
        const blobUrl = window.URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = blobUrl;
        a.download = prefix + defaultFilename;

        const cd = fileRes.headers.get('content-disposition');
        if (cd) {
            const matches = /filename="?([^"]+)"?/.exec(cd);
            if (matches && matches[1]) {
                a.download = prefix + matches[1];
            }
        }

        document.body.appendChild(a);
        a.click();

        setTimeout(() => {
            window.URL.revokeObjectURL(blobUrl);
            a.remove();
        }, 100);
    } catch (err) {
        console.warn("Internal Blob fetch failed (likely CORS), falling back to tab navigation.", err);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = downloadUrl;
        a.target = '_blank';
        a.download = prefix + defaultFilename; // Might be ignored by browser for cross-origin, but we try
        document.body.appendChild(a);
        a.click();

        setTimeout(() => { a.remove(); }, 100);
    }
}

// ── load languages & custom multiselect logic ──
function toggleLangDropdown() {
    const box = document.getElementById('lang-dropdown-box');
    if (box.style.display === 'none') {
        box.style.display = 'block';
        document.getElementById('lang-search-input').focus();
    } else {
        box.style.display = 'none';
    }
}

document.addEventListener('click', function (event) {
    const ms = document.getElementById('cloud-lang-multiselect');
    const box = document.getElementById('lang-dropdown-box');
    if (ms && box && !ms.contains(event.target)) {
        box.style.display = 'none';
    }
});

function filterLanguages() {
    const term = document.getElementById('lang-search-input').value.toLowerCase();
    const items = document.querySelectorAll('.lang-cb-item');
    items.forEach(item => {
        const text = item.textContent.toLowerCase();
        item.style.display = text.includes(term) ? 'flex' : 'none';
    });
}

function handleSearchKeydown(e) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const input = document.getElementById('lang-search-input');
        const val = input.value.trim();
        if (!val) return;

        const list = document.getElementById('lang-checkbox-list');
        const existing = Array.from(list.querySelectorAll('.lang-cb')).find(cb => cb.value.toLowerCase() === val.toLowerCase());
        if (existing) {
            existing.checked = !existing.checked;
            handleLangSelectionChange();
            input.value = '';
            filterLanguages();
        } else {
            // Add custom language code option
            const label = document.createElement('label');
            label.className = 'lang-cb-item';
            label.style.display = 'flex';
            label.style.alignItems = 'center';
            label.style.padding = '6px 8px';
            label.style.cursor = 'pointer';
            label.style.borderRadius = '4px';
            label.onmouseover = () => label.style.background = '#f5f5f5';
            label.onmouseout = () => label.style.background = 'transparent';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = val;
            cb.checked = true;
            cb.className = 'lang-cb';
            cb.style.marginRight = '8px';
            cb.onchange = handleLangSelectionChange;

            const text = document.createTextNode(`${val.toUpperCase()} (${val})`);
            label.appendChild(cb);
            label.appendChild(text);
            list.prepend(label);
            handleLangSelectionChange();
            input.value = '';
            filterLanguages();
        }
    }
}

function handleLangSelectionChange() {
    const list = document.getElementById('lang-checkbox-list');
    const prevScrollTop = list ? list.scrollTop : 0;
    const items = Array.from(list.querySelectorAll('.lang-cb-item'));

    const checked = items.filter(item => item.querySelector('.lang-cb').checked);
    const unchecked = items.filter(item => !item.querySelector('.lang-cb').checked);

    // Reorder DOM elements: checked first, then unchecked
    checked.forEach(item => list.appendChild(item));
    unchecked.forEach(item => list.appendChild(item));
    if (list) list.scrollTop = prevScrollTop;

    const chipsContainer = document.getElementById('cloud-lang-chips');
    if (chipsContainer) {
        chipsContainer.innerHTML = '';
        checked.forEach(item => {
            const text = item.textContent.trim();
            const chip = document.createElement('div');
            chip.style.background = '#e0f2fe';
            chip.style.color = '#0284c7';
            chip.style.padding = '4px 8px';
            chip.style.borderRadius = '12px';
            chip.style.fontSize = '0.75rem';
            chip.style.display = 'flex';
            chip.style.alignItems = 'center';
            chip.textContent = text;
            chipsContainer.appendChild(chip);
        });
    }

    const textEl = document.getElementById('lang-selected-text');
    if (checked.length === 0) {
        textEl.textContent = 'Select languages...';
        textEl.style.color = '#6b7280';
    } else {
        textEl.textContent = `${checked.length} language${checked.length > 1 ? 's' : ''} selected`;
        textEl.style.color = '#333';
    }
}

let isLoadingLanguages = false;

async function loadCloudLanguages() {
    const listEl = document.getElementById('lang-checkbox-list');
    if (!listEl || !appHostUrl || !token) return;
    if (isLoadingLanguages) return;

    isLoadingLanguages = true;
    listEl.innerHTML = '<div style="padding: 8px; color: #999; font-size: 0.85rem;">Loading languages...</div>';

    // Ensure wheel event is attached to dropdown box for smooth scrolling
    const dropBox = document.getElementById('lang-dropdown-box');
    if (dropBox && !dropBox._wheelAttached) {
        dropBox._wheelAttached = true;
        dropBox.addEventListener('wheel', function(e) {
            const list = document.getElementById('lang-checkbox-list');
            if (list) {
                list.scrollTop += e.deltaY;
            }
        }, { passive: true });
    }

    try {
        const url = `${appHostUrl}/services/farm/api/languages/search-all?size=5000`;
        const res = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!res.ok) throw new Error('Failed to fetch languages');
        const data = await res.json();

        listEl.innerHTML = ''; // clear loading text

        const rawList = Array.isArray(data) ? data : (data.content || data.data || []);

        // Deduplicate and extract valid languages from API response
        const seenCodes = new Set();
        const validLangs = [];

        rawList.forEach(lang => {
            if (!lang) return;
            const code = (lang.code || lang.languageCode || lang.langCode || '').trim();
            const name = (lang.name || lang.languageName || code).trim();
            if (!code && !name) return;

            const key = (code || name).toLowerCase();
            if (!seenCodes.has(key)) {
                seenCodes.add(key);
                validLangs.push({
                    code: code || name.toLowerCase(),
                    name: name || code,
                    deleted: lang.deleted
                });
            }
        });

        // Sort alphabetically by name
        validLangs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

        if (validLangs.length === 0) {
            listEl.innerHTML = '<div style="padding: 8px; color: #999; font-size: 0.85rem;">No languages found</div>';
            return;
        }

        validLangs.forEach(lang => {
            const label = document.createElement('label');
            label.className = 'lang-cb-item';
            label.style.display = 'flex';
            label.style.alignItems = 'center';
            label.style.padding = '6px 8px';
            label.style.cursor = 'pointer';
            label.style.borderRadius = '4px';

            label.onmouseover = () => label.style.background = '#f5f5f5';
            label.onmouseout = () => label.style.background = 'transparent';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = lang.code;
            cb.className = 'lang-cb';
            cb.style.marginRight = '8px';
            cb.onchange = handleLangSelectionChange;

            const text = document.createTextNode(`${lang.name} (${lang.code})`);

            label.appendChild(cb);
            label.appendChild(text);
            listEl.appendChild(label);
        });
    } catch (err) {
        console.error("Error loading languages:", err);
        listEl.innerHTML = '<div style="padding: 8px; color: #e74c3c;">Failed to load languages</div>';
    } finally {
        isLoadingLanguages = false;
    }
}

// ── screen helpers ──
function showScreen(id) {
    ['screen-login', 'screen-ops'].forEach(s => {
        document.getElementById(s).classList.toggle('active', s === id);
    });
    if (id === 'screen-ops') {
        const loginType = localStorage.getItem(LS_LOGINTYPE);
        const isMeta = (loginType === 'meta');
        document.getElementById('meta-config-section').style.display = isMeta ? 'block' : 'none';
        document.getElementById('meta-apis-section').style.display = isMeta ? 'block' : 'none';
        document.getElementById('cloud-apis-section').style.display = !isMeta ? 'block' : 'none';

        if (!isMeta) {
            loadCloudLanguages();
        }
    }
}

function updateSessionBanner() {
    const banner = document.getElementById('session-banner');
    const text = document.getElementById('session-info-text');
    const env = localStorage.getItem(LS_ENV) || '';
    const tenant = localStorage.getItem(LS_TENANT) || '';
    const username = localStorage.getItem(LS_USERNAME) || '';
    const ah = localStorage.getItem(LS_APP_HOST) || '';
    const wh = localStorage.getItem(LS_WEB_HOST) || '';
    const ltype = localStorage.getItem(LS_LOGINTYPE) || '';

    // For meta, urls might not be immediately available, so we just show the banner if token exists.
    if (token) {
        banner.style.display = '';
        const activeHost = (ltype === 'meta') ? wh : ah;
        text.textContent = `Logged in · ${ltype.toUpperCase()} · ${env}${tenant ? ' · ' + tenant : ''}${username ? ' · ' + username : ''} ${activeHost ? ' · ' + activeHost : ' (Hosts pending)'}`;
        document.getElementById('logout-btn').style.display = '';
    } else {
        banner.style.display = 'none';
        document.getElementById('logout-btn').style.display = 'none';
    }
}

// ── on page load: restore session ──
(function init() {
    const savedToken = localStorage.getItem(LS_TOKEN);
    const savedAppHost = localStorage.getItem(LS_APP_HOST);
    const savedWebHost = localStorage.getItem(LS_WEB_HOST);
    const savedTenant = localStorage.getItem(LS_TENANT);
    const savedEnv = localStorage.getItem(LS_ENV);
    const savedLType = localStorage.getItem(LS_LOGINTYPE) || 'cloud';

    if (savedTenant) document.getElementById('tenant').value = savedTenant;
    if (savedEnv) document.getElementById('env').value = savedEnv;
    document.getElementById('login-type').value = savedLType;

    // Handle login type change
    document.getElementById('login-type').addEventListener('change', function () {
        const type = this.value;
        const tenantContainer = document.getElementById('tenant-container');
        if (type === 'meta') {
            tenantContainer.style.display = 'none';
        } else {
            tenantContainer.style.display = 'block';
        }
    });
    // Trigger immediately to set correct initial state
    document.getElementById('login-type').dispatchEvent(new Event('change'));

    if (savedToken) {
        token = savedToken;
        appHostUrl = savedAppHost || '';
        webHostUrl = savedWebHost || '';
        updateSessionBanner();
        showScreen('screen-ops');
    } else {
        showScreen('screen-login');
    }
})();

// ── Reset all operational UI state ──
function resetOperationsState() {
    // Reset language multiselect & chips
    const listEl = document.getElementById('lang-checkbox-list');
    if (listEl) {
        listEl.innerHTML = '<div style="padding: 8px; color: #999; font-size: 0.85rem;">Loading languages...</div>';
    }
    const chipsEl = document.getElementById('cloud-lang-chips');
    if (chipsEl) {
        chipsEl.innerHTML = '';
    }
    const selectedTextEl = document.getElementById('lang-selected-text');
    if (selectedTextEl) {
        selectedTextEl.textContent = 'Select languages...';
        selectedTextEl.style.color = '#6b7280';
    }
    const searchInput = document.getElementById('lang-search-input');
    if (searchInput) {
        searchInput.value = '';
    }
    const dropBox = document.getElementById('lang-dropdown-box');
    if (dropBox) {
        dropBox.style.display = 'none';
    }
    const retriesEl = document.getElementById('cloud-dl-retries');
    if (retriesEl) retriesEl.value = '3';
    const intervalEl = document.getElementById('cloud-dl-interval');
    if (intervalEl) intervalEl.value = '5';

    // Clear Cloud APIs statuses, errors, and file inputs
    const cloudDlStatus = document.getElementById('cloud-dl-label-status');
    if (cloudDlStatus) { cloudDlStatus.textContent = ''; cloudDlStatus.innerHTML = ''; }
    const cloudDlError = document.getElementById('cloud-dl-label-error');
    if (cloudDlError) { cloudDlError.textContent = ''; cloudDlError.style.display = 'none'; }

    const cloudUlFile = document.getElementById('cloud-ul-file');
    if (cloudUlFile) cloudUlFile.value = '';
    const cloudUlStatus = document.getElementById('cloud-ul-status');
    if (cloudUlStatus) { cloudUlStatus.textContent = ''; cloudUlStatus.innerHTML = ''; }
    const cloudUlError = document.getElementById('cloud-ul-error');
    if (cloudUlError) { cloudUlError.textContent = ''; cloudUlError.style.display = 'none'; }

    // Clear Meta APIs & Config inputs, statuses, errors, and file inputs
    const metaTenant = document.getElementById('meta-tenant');
    if (metaTenant) metaTenant.value = '';
    const metaConfigStatus = document.getElementById('meta-config-status');
    if (metaConfigStatus) { metaConfigStatus.textContent = ''; metaConfigStatus.innerHTML = ''; }
    const metaConfigError = document.getElementById('meta-config-error');
    if (metaConfigError) { metaConfigError.textContent = ''; metaConfigError.style.display = 'none'; }

    const dlTemplateStatus = document.getElementById('dl-template-status');
    if (dlTemplateStatus) { dlTemplateStatus.textContent = ''; dlTemplateStatus.innerHTML = ''; }
    const dlTemplateError = document.getElementById('dl-template-error');
    if (dlTemplateError) { dlTemplateError.textContent = ''; dlTemplateError.style.display = 'none'; }

    const dlEngStatus = document.getElementById('dl-eng-strings-status');
    if (dlEngStatus) { dlEngStatus.textContent = ''; dlEngStatus.innerHTML = ''; }
    const dlEngError = document.getElementById('dl-eng-strings-error');
    if (dlEngError) { dlEngError.textContent = ''; dlEngError.style.display = 'none'; }

    const ulReview = document.getElementById('ul-review');
    if (ulReview) ulReview.value = 'NO_REVIEW';
    const ulUploadedBy = document.getElementById('ul-uploaded-by');
    if (ulUploadedBy) ulUploadedBy.value = '';
    const ulName = document.getElementById('ul-name');
    if (ulName) ulName.value = '';
    const ulFile = document.getElementById('ul-file');
    if (ulFile) ulFile.value = '';
    const ulTemplateStatus = document.getElementById('ul-template-status');
    if (ulTemplateStatus) { ulTemplateStatus.textContent = ''; ulTemplateStatus.innerHTML = ''; }
    const ulTemplateError = document.getElementById('ul-template-error');
    if (ulTemplateError) { ulTemplateError.textContent = ''; ulTemplateError.style.display = 'none'; }

    const dlTransId = document.getElementById('dl-translated-id');
    if (dlTransId) dlTransId.value = '';
    const dlTransStatus = document.getElementById('dl-translated-status');
    if (dlTransStatus) { dlTransStatus.textContent = ''; dlTransStatus.innerHTML = ''; }
    const dlTransError = document.getElementById('dl-translated-error');
    if (dlTransError) { dlTransError.textContent = ''; dlTransError.style.display = 'none'; }

    const ulCorrFiletype = document.getElementById('ul-corr-filetype');
    if (ulCorrFiletype) ulCorrFiletype.value = 'REVIEWED';
    const ulCorrUploadedBy = document.getElementById('ul-corr-uploaded-by');
    if (ulCorrUploadedBy) ulCorrUploadedBy.value = '';
    const ulCorrName = document.getElementById('ul-corr-name');
    if (ulCorrName) ulCorrName.value = '';
    const ulCorrFile = document.getElementById('ul-corr-file');
    if (ulCorrFile) ulCorrFile.value = '';
    const ulCorrStatus = document.getElementById('ul-corr-status');
    if (ulCorrStatus) { ulCorrStatus.textContent = ''; ulCorrStatus.innerHTML = ''; }
    const ulCorrError = document.getElementById('ul-corr-error');
    if (ulCorrError) { ulCorrError.textContent = ''; ulCorrError.style.display = 'none'; }

    // Re-enable all action buttons
    const buttonIds = [
        'login-btn', 'meta-config-btn', 'dl-template-btn', 'dl-eng-strings-btn',
        'ul-template-btn', 'dl-translated-btn', 'ul-corr-btn',
        'cloud-dl-label-btn', 'cloud-ul-btn'
    ];
    buttonIds.forEach(id => {
        const btn = document.getElementById(id);
        if (btn) btn.disabled = false;
    });

    currentTranslationId = null;
    isLoadingLanguages = false;
}

// ── 401 handler ──
function handle401() {
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_ENV);
    localStorage.removeItem(LS_TENANT);
    localStorage.removeItem(LS_USERNAME);
    localStorage.removeItem(LS_APP_HOST);
    localStorage.removeItem(LS_WEB_HOST);
    localStorage.removeItem(LS_LOGINTYPE);

    token = null; appHostUrl = null; webHostUrl = null;
    alert('Your session has expired (401). Please log in again.');
    resetOperationsState();
    updateSessionBanner();
    showScreen('screen-login');
}

// ── LOGIN ──
async function doLogin() {
    const loginType = document.getElementById('login-type').value;
    const env = document.getElementById('env').value;
    const tenant = document.getElementById('tenant').value.trim();
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value.trim();
    const errEl = document.getElementById('login-error');
    const btn = document.getElementById('login-btn');

    errEl.style.display = 'none';

    if (loginType === 'cloud' && !tenant) {
        errEl.textContent = 'Tenant Name is required for Cloud login.';
        errEl.style.display = 'block';
        return;
    }

    if (!username || !password) {
        errEl.textContent = 'Username and Password are required.';
        errEl.style.display = 'block';
        return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="material-icons" style="font-size:1rem;">hourglass_top</span> Authenticating…';

    try {
        appHostUrl = null;
        webHostUrl = null;

        const bodyObj = {
            username, password,
            grant_type: 'password',
            client_id: 'resource_server',
            client_secret: 'resource_server',
            scope: 'openid'
        };
        const body = new URLSearchParams(bodyObj);

        const loginUrl = loginType === 'meta'
            ? `${SSO_CONFIG[env]}/auth/realms/cropin/protocol/openid-connect/token`
            : `${SSO_CONFIG[env]}/auth/realms/${encodeURIComponent(tenant)}/protocol/openid-connect/token`;

        const res = await fetch(
            loginUrl,
            { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }
        );
        if (!res.ok) throw new Error(`Auth failed: ${res.status} ${res.statusText}`);
        const data = await res.json();
        if (!data.access_token) throw new Error('No access_token in response.');

        token = data.access_token;
        localStorage.setItem(LS_TOKEN, token);
        localStorage.setItem(LS_ENV, env);
        localStorage.setItem(LS_LOGINTYPE, loginType);

        if (loginType === 'cloud') {
            localStorage.setItem(LS_TENANT, tenant);
        } else {
            localStorage.removeItem(LS_TENANT);
        }
        localStorage.setItem(LS_USERNAME, username);

        // Auto-fetch/set appHost from tenant config ONLY FOR CLOUD
        const CONFIG_HOST = { QA: 'https://intl-v2.cropin.co.in', UAT: 'https://intl-v2uat.cropin.co.in' };
        const FALLBACK_HOST = { QA: 'https://au-v2.cropin.co.in', UAT: 'https://au-v2uat-gcp.cropin.co.in', PROD: 'https://cloud.cropin.in' };

        if (loginType === 'cloud') {
            try {
                if (env === 'PROD') {
                    appHostUrl = 'https://cloud.cropin.in';
                    webHostUrl = 'https://cloud.cropin.in';
                } else {
                    const cfgBase = CONFIG_HOST[env];
                    if (!cfgBase) throw new Error('no config host for env');
                    const cfgRes = await fetch(`${cfgBase}/${encodeURIComponent(tenant)}`, {
                        headers: { 'accept': 'application/json, text/plain, */*', 'accept-language': 'en-GB,en;q=0.5' }
                    });
                    if (cfgRes.ok) {
                        const cfg = await cfgRes.json();
                        if (cfg.appHost) appHostUrl = cfg.appHost.replace(/\/$/, '');
                        if (cfg.webHost) webHostUrl = cfg.webHost.replace(/\/$/, '');
                    }
                }
            } catch (_) {
                // silently ignore
            }
            // Fallbacks if auto-fetch failed
            if (!appHostUrl) appHostUrl = FALLBACK_HOST[env] || FALLBACK_HOST.QA;
            if (!webHostUrl) webHostUrl = (FALLBACK_HOST[env] || FALLBACK_HOST.QA).replace('-gcp', '');

            localStorage.setItem(LS_APP_HOST, appHostUrl);
            localStorage.setItem(LS_WEB_HOST, webHostUrl);
        } else {
            // For Meta, we don't fetch URLs here. We leave them empty until they provide the tenant on the next screen.
            appHostUrl = '';
            webHostUrl = '';
            localStorage.setItem(LS_APP_HOST, appHostUrl);
            localStorage.setItem(LS_WEB_HOST, webHostUrl);
        }

        resetOperationsState();
        updateSessionBanner();
        showScreen('screen-ops');
    } catch (err) {
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<span class="material-icons" style="font-size:1rem;">lock_open</span> Authenticate & Proceed';
    }
}


// ── LOGOUT ──
function doLogout() {
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_ENV);
    localStorage.removeItem(LS_TENANT);
    localStorage.removeItem(LS_USERNAME);
    localStorage.removeItem(LS_APP_HOST);
    localStorage.removeItem(LS_WEB_HOST);
    localStorage.removeItem(LS_LOGINTYPE);

    token = null;
    appHostUrl = null;
    webHostUrl = null;
    currentTranslationId = null;

    document.getElementById('session-banner').style.display = 'none';
    document.getElementById('logout-btn').style.display = 'none';
    // clear login fields
    ['tenant', 'username', 'password'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const errEl = document.getElementById('login-error');
    if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }

    // Reset login-type to cloud and ensure tenant field is visible
    const loginTypeEl = document.getElementById('login-type');
    if (loginTypeEl) {
        loginTypeEl.value = 'cloud';
        loginTypeEl.dispatchEvent(new Event('change'));
    }

    resetOperationsState();
    showScreen('screen-login');
}

// ── Meta Config ──
async function fetchMetaBaseUrl() {
    const tenant = document.getElementById('meta-tenant').value.trim();
    const statusEl = document.getElementById('meta-config-status');
    const errEl = document.getElementById('meta-config-error');
    const env = localStorage.getItem(LS_ENV);

    errEl.style.display = 'none';
    statusEl.textContent = '';

    if (!tenant) {
        errEl.textContent = 'Please enter a tenant name.';
        errEl.style.display = 'block';
        return;
    }

    const btn = document.getElementById('meta-config-btn');
    btn.disabled = true;
    statusEl.textContent = 'Fetching config...';
    statusEl.style.color = '#1565c0';

    try {
        let newAppHost = '';
        let newWebHost = '';
        const CONFIG_HOST = { QA: 'https://intl-v2.cropin.co.in', UAT: 'https://intl-v2uat.cropin.co.in' };
        const FALLBACK_HOST = { QA: 'https://au-v2.cropin.co.in', UAT: 'https://au-v2uat-gcp.cropin.co.in', PROD: 'https://cloud.cropin.in' };

        if (env === 'PROD') {
            newAppHost = 'https://cloud.cropin.in';
            newWebHost = 'https://cloud.cropin.in';
        } else {
            const cfgBase = CONFIG_HOST[env];
            if (!cfgBase) throw new Error('No config host for env');
            const cfgRes = await fetch(`${cfgBase}/${encodeURIComponent(tenant)}`, {
                headers: { 'accept': 'application/json, text/plain, */*', 'accept-language': 'en-GB,en;q=0.5' }
            });
            if (cfgRes.ok) {
                const cfg = await cfgRes.json();
                if (cfg.appHost) newAppHost = cfg.appHost.replace(/\/$/, '');
                if (cfg.webHost) newWebHost = cfg.webHost.replace(/\/$/, '');
            }
        }

        if (!newAppHost) {
            newAppHost = FALLBACK_HOST[env] || FALLBACK_HOST.QA;
            console.warn("Failed to fetch appHost dynamically, using fallback.");
        }
        if (!newWebHost) {
            newWebHost = (FALLBACK_HOST[env] || FALLBACK_HOST.QA).replace('-gcp', '');
            console.warn("Failed to fetch webHost dynamically, using fallback.");
        }

        appHostUrl = newAppHost;
        webHostUrl = newWebHost;
        localStorage.setItem(LS_APP_HOST, appHostUrl);
        localStorage.setItem(LS_WEB_HOST, webHostUrl);
        updateSessionBanner();

        statusEl.textContent = `Base URL configured: ${webHostUrl}`;
        statusEl.style.color = '#2e7d32';
    } catch (err) {
        errEl.textContent = `Error fetching config: ${err.message}`;
        errEl.style.display = 'block';
        statusEl.textContent = '';
    } finally {
        btn.disabled = false;
    }
}

// ── API: Download Template ──
async function doDownloadTemplate() {
    const btn = document.getElementById('dl-template-btn');
    const statusEl = document.getElementById('dl-template-status');
    const errEl = document.getElementById('dl-template-error');
    const ltype = localStorage.getItem(LS_LOGINTYPE);

    // Pick base URL: download API prefers webHost for meta, appHost for cloud
    const urlBase = (ltype === 'meta') ? webHostUrl : appHostUrl;

    if (!token || !urlBase) {
        handle401();
        return;
    }

    errEl.style.display = 'none';
    statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Requesting template URL...';
    statusEl.style.color = '#1565c0';
    btn.disabled = true;

    try {
        const url = `${urlBase}/meta/api/language-translates/download-template`;

        const res = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            }
        });

        if (res.status === 401) { handle401(); return; }
        if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

        const downloadUrl = await extractDownloadUrl(res);
        if (!downloadUrl) throw new Error('Could not find download URL in the API response. Check console for details.');

        statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Template URL received. Downloading internally...';
        await triggerInternalDownload(downloadUrl, "translation_template.xlsx");

        statusEl.innerHTML = '<span class="material-icons" style="font-size:1rem;">check_circle</span> Template downloaded successfully.';
        statusEl.style.color = '#2e7d32';
    } catch (err) {
        console.error("Download Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
        btn.disabled = false;
    }
}

// ── API: Download English Strings ──
async function doDownloadEnglishStrings() {
    const btn = document.getElementById('dl-eng-strings-btn');
    const statusEl = document.getElementById('dl-eng-strings-status');
    const errEl = document.getElementById('dl-eng-strings-error');
    const ltype = localStorage.getItem(LS_LOGINTYPE);

    const urlBase = (ltype === 'meta') ? webHostUrl : appHostUrl;

    if (!token || !urlBase) {
        handle401();
        return;
    }

    errEl.style.display = 'none';
    statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Requesting english strings URL...';
    statusEl.style.color = '#2980b9';
    btn.disabled = true;

    try {
        const url = `${urlBase}/meta/api/language-translates/download-english-strings`;

        const res = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            }
        });

        if (res.status === 401) { handle401(); return; }
        if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

        const downloadUrl = await extractDownloadUrl(res);
        if (!downloadUrl) throw new Error('Could not find download URL in the API response. Check console for details.');

        statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Strings URL received. Downloading internally...';
        await triggerInternalDownload(downloadUrl, "english_strings.xlsx");

        statusEl.innerHTML = '<span class="material-icons" style="font-size:1rem;">check_circle</span> English strings downloaded successfully.';
        statusEl.style.color = '#2e7d32';
    } catch (err) {
        console.error("Download Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}

// ── CLOUD API 1: Download Translation Template File ──
async function doCloudDownloadLabel() {
    const btn = document.getElementById('cloud-dl-label-btn');
    const statusEl = document.getElementById('cloud-dl-label-status');
    const errEl = document.getElementById('cloud-dl-label-error');
    const tenant = localStorage.getItem(LS_TENANT);

    if (!token || !appHostUrl) {
        handle401();
        return;
    }

    if (!tenant) {
        errEl.textContent = 'Tenant name is missing. Please log in again.';
        errEl.style.display = 'block';
        return;
    }

    errEl.style.display = 'none';
    statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Requesting translation template URL...';
    statusEl.style.color = '#1abc9c';
    btn.disabled = true;

    try {
        const checkboxes = document.querySelectorAll('.lang-cb:checked');
        const selectedCodes = Array.from(checkboxes).map(cb => cb.value);
        const langCodesInput = selectedCodes.join(',');

        const paramsObj = { tenant: tenant };
        if (langCodesInput) {
            paramsObj.languageCodes = langCodesInput;
        }

        const queryParams = new URLSearchParams(paramsObj);
        const url = `${appHostUrl}/services/fileupload-service/api/language-downloads/template?${queryParams.toString()}`;

        let res;

        let maxRetries = parseInt(document.getElementById('cloud-dl-retries').value, 10);
        if (isNaN(maxRetries) || maxRetries < 0) maxRetries = 0;
        if (maxRetries > 3) maxRetries = 3;

        let delayInterval = parseInt(document.getElementById('cloud-dl-interval').value, 10);
        if (isNaN(delayInterval) || delayInterval < 1) delayInterval = 1;
        if (delayInterval > 30) delayInterval = 30;

        const delayMs = delayInterval * 1000;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 1) {
                    statusEl.innerHTML = `<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Attempt ${attempt}... Retrying download request...`;
                }

                res = await fetch(url, {
                    method: 'GET',
                    headers: { 'Authorization': `Bearer ${token}` }
                });

                if (res.status === 401) { handle401(); return; }
                if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

                // If successful, break out of the retry loop
                break;
            } catch (err) {
                if (attempt === maxRetries) {
                    throw new Error(`Failed after ${maxRetries} attempts. Last error: ${err.message}`);
                }
                console.warn(`Attempt ${attempt} failed. Retrying in ${delayMs / 1000}s...`, err);
                statusEl.innerHTML = `<span class="material-icons spinner" style="font-size:1rem; color:#f39c12;">autorenew</span> Attempt ${attempt} failed, retrying in ${delayMs / 1000}s...`;
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }

        statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> File received. Generating download...';

        const blob = await res.blob();

        let baseFilename = `${tenant}`;
        if (langCodesInput) {
            // Strip spaces and replace commas with underscores (e.g., 'en, es' -> 'en_es')
            baseFilename += `_${langCodesInput.replace(/\s+/g, '').replace(/,/g, '_')}`;
        }
        baseFilename += '.xlsx';

        // Add environment prefix
        const env = localStorage.getItem(LS_ENV) || '';
        const prefix = env ? `${env}_` : '';
        let finalFilename = prefix + baseFilename;

        const blobUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = blobUrl;
        a.download = finalFilename;
        document.body.appendChild(a);
        a.click();

        setTimeout(() => {
            window.URL.revokeObjectURL(blobUrl);
            a.remove();
        }, 100);

        statusEl.innerHTML = '<span class="material-icons" style="font-size:1rem;">check_circle</span> Translation template downloaded successfully.';
        statusEl.style.color = '#2e7d32';
    } catch (err) {
        console.error("Cloud Download Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}

// ── CLOUD API 2: Upload Corrected Translation File ──
async function doCloudUploadTemplate() {
    const btn = document.getElementById('cloud-ul-btn');
    const statusEl = document.getElementById('cloud-ul-status');
    const errEl = document.getElementById('cloud-ul-error');
    const fileInput = document.getElementById('cloud-ul-file');
    const tenant = localStorage.getItem(LS_TENANT);

    if (!token || !appHostUrl) {
        handle401();
        return;
    }

    if (!tenant) {
        errEl.textContent = 'Tenant name is missing. Please log in again.';
        errEl.style.display = 'block';
        return;
    }

    if (!fileInput.files || fileInput.files.length === 0) {
        errEl.textContent = 'Please select a file to upload.';
        errEl.style.display = 'block';
        return;
    }

    errEl.style.display = 'none';
    statusEl.textContent = 'Uploading file...';
    statusEl.style.color = '#f39c12';
    btn.disabled = true;

    try {
        const formData = new FormData();
        formData.append('tenant', tenant);
        formData.append('file', fileInput.files[0]);

        const url = `${appHostUrl}/services/fileupload-service/api/language-uploads/template`;

        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            },
            body: formData
        });

        if (res.status === 401) { handle401(); return; }

        let data;
        const textStr = await res.text();
        try { data = JSON.parse(textStr); } catch (e) { data = textStr; }

        console.log("Cloud Upload Template API Response:", data);

        if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

        const formattedData = typeof data === 'object' ? JSON.stringify(data, null, 2) : data;
        statusEl.innerHTML = `
            <div style="margin-bottom: 8px; color: #2e7d32;"><strong>Upload successful!</strong> Response:</div>
            <pre style="background: #f8fafc; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 0.8rem; color: #334155; border: 1px solid #e2e8f0; margin: 0; max-height: 250px; overflow-y: auto;">${formattedData}</pre>
        `;
    } catch (err) {
        console.error("Cloud Upload Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}
// ── API: Upload Template ──
async function doUploadTemplate() {
    const btn = document.getElementById('ul-template-btn');
    const statusEl = document.getElementById('ul-template-status');
    const errEl = document.getElementById('ul-template-error');
    const ltype = localStorage.getItem(LS_LOGINTYPE);

    const reviewTrans = document.getElementById('ul-review').value.trim();
    const uploadedBy = document.getElementById('ul-uploaded-by').value.trim();
    const nameStr = document.getElementById('ul-name').value.trim();
    const fileInput = document.getElementById('ul-file');

    const urlBase = (ltype === 'meta') ? webHostUrl : appHostUrl;

    if (!token || !urlBase) {
        handle401();
        return;
    }

    if (!fileInput.files.length) {
        errEl.textContent = 'Please select a file to upload.';
        errEl.style.display = 'block';
        return;
    }
    if (!reviewTrans || !uploadedBy || !nameStr) {
        errEl.textContent = 'Please fill out all required parameters.';
        errEl.style.display = 'block';
        return;
    }

    errEl.style.display = 'none';
    statusEl.textContent = 'Uploading template...';
    statusEl.style.color = '#1565c0';
    btn.disabled = true;

    try {
        const formData = new FormData();
        // Typically the backend expects the multipart field name to be 'file'
        formData.append('file', fileInput.files[0]);

        const queryParams = new URLSearchParams({
            reviewTranslation: reviewTrans,
            uploadedBy: uploadedBy,
            name: nameStr
        });

        const url = `${urlBase}/meta/api/language-translates/google-template?${queryParams.toString()}`;

        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
                // Do NOT set Content-Type; let browser set it automatically with boundary for FormData
            },
            body: formData
        });

        if (res.status === 401) { handle401(); return; }
        if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

        const data = await res.json();
        console.log("Upload Template API Response:", data);

        if (data.id) {
            currentTranslationId = data.id;
            statusEl.innerHTML = `<strong>Upload successful!</strong> Translation ID captured: <code>${currentTranslationId}</code>`;
            statusEl.style.color = '#2e7d32';
            // Auto-fill for the next step
            document.getElementById('dl-translated-id').value = currentTranslationId;
        } else {
            statusEl.textContent = 'Upload successful, but no ID returned in response.';
            statusEl.style.color = '#f39c12';
        }
    } catch (err) {
        console.error("Upload Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}

// ── API: Download Translated File ──
async function doDownloadTranslatedFile() {
    const btn = document.getElementById('dl-translated-btn');
    const statusEl = document.getElementById('dl-translated-status');
    const errEl = document.getElementById('dl-translated-error');
    const ltype = localStorage.getItem(LS_LOGINTYPE);

    const transId = document.getElementById('dl-translated-id').value.trim();

    const urlBase = (ltype === 'meta') ? webHostUrl : appHostUrl;

    if (!token || !urlBase) {
        handle401();
        return;
    }

    if (!transId) {
        errEl.textContent = 'Please provide a Translation Upload ID.';
        errEl.style.display = 'block';
        return;
    }

    errEl.style.display = 'none';
    statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Requesting translated file URL...';
    statusEl.style.color = '#8e44ad';
    btn.disabled = true;

    try {
        const queryParams = new URLSearchParams({
            translationUploadId: transId
        });

        const url = `${urlBase}/meta/api/language-translates/download-translated-file?${queryParams.toString()}`;

        const res = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            }
        });

        if (res.status === 401) { handle401(); return; }
        if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

        const downloadUrl = await extractDownloadUrl(res);
        if (!downloadUrl) throw new Error('Could not find download URL in the API response. Check console for details.');

        statusEl.innerHTML = '<span class="material-icons spinner" style="font-size:1rem;">autorenew</span> Template URL received. Downloading internally...';
        await triggerInternalDownload(downloadUrl, `translated_template_${transId}.xlsx`);

        statusEl.innerHTML = '<span class="material-icons" style="font-size:1rem;">check_circle</span> Translated Template downloaded successfully.';
        statusEl.style.color = '#2e7d32';
    } catch (err) {
        console.error("Download Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}

// ── API: Upload Corrected Translation ──
async function doUploadCorrectedTranslation() {
    const btn = document.getElementById('ul-corr-btn');
    const statusEl = document.getElementById('ul-corr-status');
    const errEl = document.getElementById('ul-corr-error');
    const ltype = localStorage.getItem(LS_LOGINTYPE);

    const fileType = document.getElementById('ul-corr-filetype').value.trim();
    const uploadedBy = document.getElementById('ul-corr-uploaded-by').value.trim();
    const nameStr = document.getElementById('ul-corr-name').value.trim();
    const fileInput = document.getElementById('ul-corr-file');

    const urlBase = (ltype === 'meta') ? webHostUrl : appHostUrl;

    if (!token || !urlBase) {
        handle401();
        return;
    }

    if (!fileInput.files.length) {
        errEl.textContent = 'Please select a corrected file to upload.';
        errEl.style.display = 'block';
        return;
    }
    if (!fileType || !uploadedBy || !nameStr) {
        errEl.textContent = 'Please fill out all required parameters.';
        errEl.style.display = 'block';
        return;
    }

    errEl.style.display = 'none';
    statusEl.textContent = 'Uploading corrected translation...';
    statusEl.style.color = '#e67e22';
    btn.disabled = true;

    try {
        const formData = new FormData();
        formData.append('file', fileInput.files[0]);

        const queryParams = new URLSearchParams({
            uploadedBy: uploadedBy,
            fileType: fileType,
            name: nameStr
        });

        const url = `${urlBase}/meta/api/language-translates/corrected-translation?${queryParams.toString()}`;

        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            },
            body: formData
        });

        if (res.status === 401) { handle401(); return; }
        if (!res.ok) throw new Error(`API failed: ${res.status} ${res.statusText}`);

        const data = await res.json();
        console.log("Upload Corrected Translation API Response:", data);

        if (data.id || data.success || res.ok) {
            statusEl.innerHTML = `<strong>Upload successful!</strong> Corrected translation has been uploaded.`;
            statusEl.style.color = '#2e7d32';
        } else {
            statusEl.textContent = 'Upload completed but response format is unknown.';
            statusEl.style.color = '#f39c12';
        }
    } catch (err) {
        console.error("Upload Corrected Error:", err);
        statusEl.textContent = '';
        errEl.textContent = err.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}


````
