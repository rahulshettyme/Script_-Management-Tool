// =============================================================================
// QA-Ops Workbench → Translation bridge (runs INSIDE the translation iframe)
// Loaded BEFORE translation.js. Adds, without changing the replica's UI/API behaviour:
//   1. Role access : only the admin role (meta-admin) may use Meta login; everyone else = Cloud only.
//   2. Back button : returns to the "Script Execution" operation of the parent workbench.
//   3. History     : qaopsAuditBegin(action) → .ok(info) / .fail(message) records each Cropin call
//                    in Execution History (POST /api/operations/translation/audit).
// The role comes from the parent page (window.parent.QAOpsOperations, operations/operation_switcher.js).
// NOTE: this is UI gating only — Cropin calls go straight from the browser; real access is decided by the
// user's Cropin credentials.
// =============================================================================
(function () {
    'use strict';

    const SESSION_KEYS = [
        'translation_token', 'translation_env', 'translation_tenant', 'translation_username',
        'translation_app_host', 'translation_web_host', 'translation_logintype'
    ];

    function host() {
        try {
            if (window.parent && window.parent !== window && window.parent.QAOpsOperations) {
                return window.parent.QAOpsOperations;
            }
        } catch (e) { /* cross-origin parent: treat as no host */ }
        return null;
    }

    function isAdmin() {
        const h = host();
        return !!(h && h.isAdmin());
    }

    function portalUserName() {
        const h = host();
        return (h && h.getUserName()) || 'Unknown';
    }

    // ── 1. Role access ────────────────────────────────────────────────────────
    // Before translation.js restores the saved session: a non-admin may not resume a Meta session
    // (e.g. an admin used Meta earlier in the same browser).
    if (!isAdmin() && localStorage.getItem('translation_logintype') === 'meta') {
        SESSION_KEYS.forEach(k => localStorage.removeItem(k));
    }

    function applyAccess() {
        const admin = isAdmin();
        const select = document.getElementById('login-type');
        if (!select) return;
        const metaOption = select.querySelector('option[value="meta"]');
        if (metaOption) {
            metaOption.hidden = !admin;
            metaOption.disabled = !admin;
        }
        if (!admin && select.value === 'meta') {
            select.value = 'cloud';
            select.dispatchEvent(new Event('change'));
        }
        // Access removed while a Meta session is open → end that session.
        if (!admin && localStorage.getItem('translation_logintype') === 'meta' && typeof window.doLogout === 'function') {
            window.doLogout();
        }
    }
    window.qaopsApplyTranslationAccess = applyAccess;

    // Block a Meta login attempt by a non-admin even if the option was re-enabled by hand.
    document.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('#login-btn') : null;
        if (!btn) return;
        const select = document.getElementById('login-type');
        if (select && select.value === 'meta' && !isAdmin()) {
            e.preventDefault();
            e.stopImmediatePropagation();
            applyAccess();
        }
    }, true);

    document.addEventListener('DOMContentLoaded', applyAccess);

    window.addEventListener('message', function (event) {
        if (event.origin !== window.location.origin) return;
        if (event.data && event.data.type === 'qaops:access-changed') applyAccess();
    });

    // ── 2. Back button ────────────────────────────────────────────────────────
    window.qaopsTranslationBack = function () {
        const h = host();
        if (h && typeof h.selectOperation === 'function') {
            h.selectOperation('script_execution');
        } else {
            window.location.href = '/';
        }
    };

    // ── 3. Execution history ──────────────────────────────────────────────────
    function formatDuration(ms) { // same format as script.js formatDuration
        if (ms < 1000) return `${ms}ms`;
        const totalSeconds = ms / 1000;
        if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = Math.floor(totalSeconds % 60);
        return hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : `${minutes}m ${seconds}s`;
    }

    function toBase64(blob) {
        return new Promise(resolve => {
            try {
                const reader = new FileReader();
                reader.onload = e => resolve(String(e.target.result).split(',')[1] || null);
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(blob);
            } catch (e) {
                resolve(null);
            }
        });
    }

    function baseName(name) {
        const n = String(name || '');
        const dot = n.lastIndexOf('.');
        return dot > 0 ? n.slice(0, dot) : n;
    }

    async function sendRecord(ctx, ok, info) {
        const payload = {
            isLocal: window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1',
            action: ctx.action,
            loginType: ctx.loginType,
            environment: ctx.environment,
            user: ctx.user,
            team: ctx.team,
            tenant: ctx.tenant || '—',
            loginUser: ctx.loginUser || '—',
            dateTime: new Date(ctx.startedAt).toISOString(),
            executionTime: formatDuration(Date.now() - ctx.startedAt),
            success: ok,
            errorMessage: ok ? '' : String(info.error || 'Failed'),
            translationId: String(info.translationId || ctx.translationId || ''),
            inputFileName: null, inputFileBase64: null,
            outputFileName: null, outputFileBase64: null
        };

        if (ctx.inputFile) {
            payload.inputFileName = ctx.inputFile.name;
            payload.inputFileBase64 = await toBase64(ctx.inputFile);
        }
        if (info.output && info.output.blob) {
            payload.outputFileName = info.output.filename || `${ctx.action}.xlsx`;
            payload.outputFileBase64 = await toBase64(info.output.blob);
        } else if (typeof info.responseText === 'string' && info.responseText) {
            const stem = ctx.inputFile ? baseName(ctx.inputFile.name) : ctx.action;
            payload.outputFileName = `${stem}_response.json`;
            payload.outputFileBase64 = await toBase64(new Blob([info.responseText], { type: 'application/json' }));
        }

        const res = await fetch('/api/operations/translation/audit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    }

    // Called by translation.js right before the Cropin request. Context is captured now because a 401
    // clears the session (localStorage + form) before the outcome is known.
    window.qaopsAuditBegin = function (action, extra) {
        extra = extra || {};
        const loginType = localStorage.getItem('translation_logintype') === 'meta' ? 'Meta' : 'Cloud';
        const metaTenantEl = document.getElementById('meta-tenant');
        const ctx = {
            action,
            loginType,
            startedAt: Date.now(),
            environment: localStorage.getItem('translation_env') || '',
            tenant: loginType === 'Meta'
                ? (metaTenantEl ? metaTenantEl.value.trim() : '')
                : (localStorage.getItem('translation_tenant') || ''),
            loginUser: localStorage.getItem('translation_username') || '',
            user: portalUserName(),
            team: isAdmin() ? 'qa_team' : 'cs_team',
            inputFile: extra.inputFile || null,
            translationId: extra.translationId || ''
        };
        let finished = false;
        const finish = (ok, info) => {
            if (finished) return;
            finished = true;
            sendRecord(ctx, ok, info || {}).catch(e => console.warn('[Translation] history record failed:', e));
        };
        return {
            ok: info => finish(true, info),
            fail: message => finish(false, { error: message })
        };
    };
})();
