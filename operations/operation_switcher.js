// =============================================================================
// Operations dropdown — createbulkdata.html
// "Script Execution" (default, always selected on page load) = the existing workbench, untouched.
// Other operations (Translation, ...) each live in operations/<name>/ and are shown in their own view
// (an iframe, so their CSS/JS can never affect the script-execution page).
//
// Rule for future features: add a new entry to OPERATIONS + a view container in createbulkdata.html +
// files under operations/<name>/. Do NOT change the script-execution path (script.js / executor / runner).
//
// Exposes window.QAOpsOperations (used by operation iframes and Execution History):
//   isAdmin(), isAdminRole(role), getRole(), getUserName(), getCurrent(), selectOperation(op)
// Role rule (same everywhere): only "meta-admin" is admin; any other role or no role = normal (CS) user.
// =============================================================================
(function () {
    'use strict';

    const ADMIN_ROLE = 'meta-admin';
    const DEFAULT_OPERATION = 'script_execution';

    const OPERATIONS = {
        script_execution: { label: 'Script Execution' },
        translation: {
            label: 'Translation',
            viewId: 'operation-view-translation',
            frameId: 'translation-frame',
            src: 'operations/translation/translation.html'
        },
        // Admin-only: the option itself is hidden for everyone but the admin role.
        action_feedback_config: {
            label: 'Action and Feedback Configuration',
            adminOnly: true,
            viewId: 'operation-view-action-feedback-config',
            frameId: 'action-feedback-config-frame',
            src: 'operations/action_feedback_config/action_feedback_config.html'
        }
    };

    const state = { role: null, userName: null, current: DEFAULT_OPERATION };

    function isAdminRole(role) {
        return role === ADMIN_ROLE;
    }

    function operationFrames() {
        return Object.keys(OPERATIONS)
            .map(key => OPERATIONS[key].frameId && document.getElementById(OPERATIONS[key].frameId))
            .filter(Boolean);
    }

    // Tell loaded operation iframes to re-check access (role arrives asynchronously from the portal).
    function notifyFrames() {
        operationFrames().forEach(frame => {
            try {
                if (frame.getAttribute('src') && frame.contentWindow) {
                    frame.contentWindow.postMessage({ type: 'qaops:access-changed' }, window.location.origin);
                }
            } catch (e) { /* ignore */ }
        });
    }

    // Admin-only operations: their <option> is hidden until the admin role is known. The role arrives
    // asynchronously from the portal, so this runs again on every role change.
    function applyOptionAccess() {
        const select = document.getElementById('operation-select');
        if (!select) return;
        const admin = isAdminRole(currentRole());
        Object.keys(OPERATIONS).forEach(key => {
            if (!OPERATIONS[key].adminOnly) return;
            const option = typeof select.querySelector === 'function'
                ? select.querySelector('option[value="' + key + '"]')
                : null;
            if (option) {
                option.hidden = !admin;
                option.disabled = !admin;
            }
            // Access removed while that operation was open -> back to Script Execution.
            if (!admin && state.current === key) {
                select.value = DEFAULT_OPERATION;
                applyOperation(DEFAULT_OPERATION);
            }
        });
    }

    function setRole(role) {
        if (!role || role === state.role) return;
        state.role = role;
        applyOptionAccess();
        notifyFrames();
    }

    // Same sources as script.js: portal iframe message (prod) and local_role/local_user (localhost).
    window.addEventListener('message', function (event) {
        const data = event && event.data;
        if (!data || typeof data !== 'object') return;
        if (data.userRoleType) setRole(data.userRoleType);
        if (data.userName) state.userName = data.userName;
    });

    function loadLocalIdentity() {
        const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        if (!isLocal) return;
        fetch('/api/env-urls')
            .then(res => res.json())
            .then(data => {
                if (data && data.local_role) setRole(data.local_role);
                if (data && data.local_user && !state.userName) state.userName = data.local_user;
            })
            .catch(e => console.warn('[Operations] Could not load local role:', e));
    }

    function applyOperation(op) {
        const workbench = document.getElementById('workbench-view');
        if (!workbench) return;
        const config = OPERATIONS[op];
        const viewIds = Object.keys(OPERATIONS).map(k => OPERATIONS[k].viewId).filter(Boolean);

        Array.prototype.forEach.call(workbench.children, child => {
            if (child.id === 'operation-bar') return;
            if (viewIds.indexOf(child.id) !== -1) {
                child.classList.toggle('op-hidden', child.id !== config.viewId);
            } else {
                // Existing script-execution blocks (configuration grid, results)
                child.classList.toggle('op-hidden', op !== DEFAULT_OPERATION);
            }
        });

        // Lazy-load: an operation page (and its external calls) loads only when first selected.
        if (config.frameId && config.src) {
            const frame = document.getElementById(config.frameId);
            if (frame && !frame.getAttribute('src')) frame.setAttribute('src', config.src);
        }
        state.current = op;
    }

    function selectOperation(op) {
        const select = document.getElementById('operation-select');
        if (!OPERATIONS[op]) op = DEFAULT_OPERATION;
        // Admin-only operation picked without the admin role: stay where we are.
        if (OPERATIONS[op].adminOnly && !isAdminRole(currentRole())) {
            if (select) select.value = state.current;
            return false;
        }
        if (op !== state.current && window.isExecutionActive) {
            alert('A script execution is in progress. Please wait for it to finish before switching operation.');
            if (select) select.value = state.current;
            return false;
        }
        if (select) select.value = op;
        applyOperation(op);
        return true;
    }

    // Fallback to the values script.js already captured (read-only), in case a portal message arrived
    // before this file was loaded.
    function currentRole() {
        if (state.role) return state.role;
        try { return (typeof userRoleType !== 'undefined' && userRoleType) ? userRoleType : null; } catch (e) { return null; }
    }
    function currentUserName() {
        if (state.userName) return state.userName;
        try { return (typeof userName !== 'undefined' && userName) ? userName : null; } catch (e) { return null; }
    }

    window.QAOpsOperations = {
        isAdminRole,
        isAdmin: () => isAdminRole(currentRole()),
        getRole: currentRole,
        getUserName: currentUserName,
        getCurrent: () => state.current,
        selectOperation
    };

    function init() {
        const select = document.getElementById('operation-select');
        if (!select) return;
        // Always start on Script Execution (also overrides browser form restore on reload).
        select.value = DEFAULT_OPERATION;
        applyOperation(DEFAULT_OPERATION);
        applyOptionAccess();
        select.addEventListener('change', () => selectOperation(select.value));
        loadLocalIdentity();
    }

    init();
})();
