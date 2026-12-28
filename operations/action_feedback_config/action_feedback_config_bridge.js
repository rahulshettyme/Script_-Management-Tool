// =============================================================================
// QA-Ops Workbench -> Action and Feedback Configuration bridge (runs INSIDE the operation iframe).
// Loaded BEFORE action_feedback_config.js. It adds, without changing the page's own behaviour:
//   1. Role access : the WHOLE operation is admin-only (role "meta-admin"). A non-admin sees a
//                    "no access" screen, the page's session is cleared and no Cropin call is made.
//   2. Back button : returns to the "Script Execution" operation of the parent workbench.
// The role comes from the parent page (window.parent.QAOpsOperations, operations/operation_switcher.js).
// NOTE: this is UI gating only — real access is decided by the user's own Cropin credentials.
// =============================================================================
(function () {
    'use strict';

    const SESSION_KEYS = [
        'afc_token', 'afc_env', 'afc_tenant', 'afc_username', 'afc_app_host', 'afc_exp'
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

    window.qaopsAfcIsAdmin = isAdmin;
    window.qaopsAfcUserName = portalUserName;

    // ── 1. Role access ────────────────────────────────────────────────────────
    // Before the page restores a saved session: a non-admin may not resume one left by an admin.
    if (!isAdmin()) SESSION_KEYS.forEach(k => localStorage.removeItem(k));

    function applyAccess() {
        const admin = isAdmin();
        const denied = document.getElementById('afc-no-access');
        const shell = document.getElementById('afc-shell');
        if (!denied || !shell) return;
        denied.classList.toggle('afc-hidden', admin);
        shell.classList.toggle('afc-hidden', !admin);
        if (!admin) {
            SESSION_KEYS.forEach(k => localStorage.removeItem(k));
            // Access removed while a session was open -> end it.
            if (typeof window.afcForceLogout === 'function') window.afcForceLogout();
        }
    }
    window.qaopsApplyAfcAccess = applyAccess;

    document.addEventListener('DOMContentLoaded', applyAccess);

    window.addEventListener('message', function (event) {
        if (event.origin !== window.location.origin) return;
        if (event.data && event.data.type === 'qaops:access-changed') applyAccess();
    });

    // ── 2. Back button ────────────────────────────────────────────────────────
    window.qaopsAfcBack = function () {
        const h = host();
        if (h && typeof h.selectOperation === 'function') {
            h.selectOperation('script_execution');
        } else {
            window.location.href = '/';
        }
    };
})();
