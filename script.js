// =============================================
// DATA GENERATE SCRIPT (Production Environment)
// =============================================
/**
 * CRITICAL ARCHITECTURE RULE:
 * This file handles the "Bulk Execution" of scripts (Production).
 * The Development/Test logic is located in `Data Generate/script_management_v2.js`.
 * 
 * Logic regarding Attributes, API URLs, and Data Injection MUST match `script_management_v2.js`.
 */

// State
window.isExecutionActive = false;
window.addEventListener('beforeunload', function(e) {
    if (window.isExecutionActive) {
        e.preventDefault();
        e.returnValue = '';
    }
});
let authToken = null;
let currentEnvironment = null;
let currentTenant = null;
let selectedDataType = null;
let uploadedData = [];
let executionResults = [];
let savedLocations = [];
let isPreReqChecked = false;
let preReqFeedback = '';
let ENVIRONMENT_API_URLS = {};
let ENVIRONMENT_URLS = {};
let loginComponent = null;

// ── ResultsFilter instance for the production results table ──────────────────
let activeResultsFilter = null;

// =============================================
// IFRAME MESSAGE LISTENER (userRoleType)
// =============================================
let userRoleType = null;
let userName = null; // Captured from iframe message (prod) or local_user in secrets (local)
let loginUser = null; // Captured from login component (actual username used for authentication)

window.addEventListener('message', (event) => {
    if (event && event.data && event.data.userRoleType) {
        userRoleType = event.data.userRoleType;
        applyRoleBasedDropdown(userRoleType);
        if (historyManager) historyManager.userRole = userRoleType;
    }
    if (event && event.data && event.data.userName) {
        userName = event.data.userName;
        console.log(`[Audit] userName set from iframe: ${userName}`);
    }
});

function applyRoleBasedDropdown(role) {
    const select = elements.dataNeededForSelect || document.getElementById('data-needed-for');
    if (!select) return;

    const qaOption = select.querySelector('option[value="qa_team"]');
    if (!qaOption) return;

    if (role === 'meta-admin') {
        // Admin: show both teams
        qaOption.hidden = false;
        qaOption.disabled = false;
    } else {
        // Any other role (meta-csm, meta-product, unknown): hide QA Team option, auto-select CS Team.
        // With no role at all the QA option stays hidden by default in createbulkdata.html.
        qaOption.hidden = true;
        qaOption.disabled = true;
        select.value = 'cs_team';
        select.dispatchEvent(new Event('change'));
    }
}

// Load Env URLs on start
async function loadEnvUrls() {
    try {
        const res = await fetch('/api/env-urls');
        const data = await res.json();
        ENVIRONMENT_API_URLS = data.environment_api_urls || {};
        ENVIRONMENT_URLS = data.environment_urls || {};
        
        // Local Testing Role & User Support
        const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        if (isLocal) {
            if (data.local_role) {
                console.log(`[LocalTest] Applying local_role: ${data.local_role}`);
                userRoleType = data.local_role;
                applyRoleBasedDropdown(userRoleType);
                if (historyManager) historyManager.userRole = userRoleType;
            }
            if (data.local_user && !userName) {
                userName = data.local_user;
                console.log(`[LocalTest] userName set from secrets: ${userName}`);
            }
        }

        console.log('Loaded Environment URLs:', Object.keys(ENVIRONMENT_API_URLS));
    } catch (e) {
        console.error('Failed to load env URLs:', e);
    }
}


// Helper to get URLs for environment
function getEnvUrls(environment) {
    let apiBaseUrl = null;
    let frontendUrl = null;

    if (environment) {
        // Case-insensitive lookup
        const apiKeys = Object.keys(ENVIRONMENT_API_URLS);
        const envKey = apiKeys.find(k => k.toLowerCase() === environment.toLowerCase());
        if (envKey) {
            apiBaseUrl = ENVIRONMENT_API_URLS[envKey];
        }

        const feKeys = Object.keys(ENVIRONMENT_URLS);
        const feKey = feKeys.find(k => k.toLowerCase() === environment.toLowerCase());
        if (feKey) {
            frontendUrl = ENVIRONMENT_URLS[feKey];
        }
    }
    return { apiBaseUrl, frontendUrl };
}

// Constants for coordinate generation
const ACRE_M2 = 4046.8564224;

// =============================================
// RESET STATE (Partial Reset - Persists Login)
// =============================================
function resetState(keepLoginVisible = false) {
    // DO NOT CLEAR AUTH TOKEN IF REQUESTED
    if (!keepLoginVisible) {
        authToken = null;
        currentEnvironment = null;
        currentTenant = null;
    }

    uploadedData = [];
    executionResults = [];
    isPreReqChecked = false;
    preReqFeedback = '';

    // Reset UI
    if (elements.fileName) elements.fileName.textContent = 'Supported formats: .xlsx, .xls';
    if (elements.fileUpload) {
        elements.fileUpload.value = '';
        elements.fileUpload.setAttribute('accept', '.xlsx, .xls');
    }
    if (elements.executeBtn) {
        elements.executeBtn.disabled = true;
        elements.executeBtn.textContent = '🚀 Execute Data Creation';
    }
    if (elements.consentBtn) {
        elements.consentBtn.style.display = 'none';
        elements.consentBtn.textContent = '📝 Acknowledge Bulk Execution Pre-requisites';
        elements.consentBtn.classList.remove('accepted');
    }
    if (elements.consentCheckbox) elements.consentCheckbox.checked = false;
    if (elements.consentFeedback) elements.consentFeedback.value = '';
    if (elements.consentSaveBtn) elements.consentSaveBtn.disabled = true;
    if (elements.consentModal) elements.consentModal.classList.add('hidden');
    if (elements.uploadLabel) elements.uploadLabel.textContent = '📂 Choose Excel File';
    
    // Handle Visibility during Reset
    if (keepLoginVisible && authToken) {
        // If we are keeping login, ensure upload workflow stays visible
        // AND ensure the login section (containing the Logout button) stays visible
        if (elements.loginSection) elements.loginSection.classList.remove('hidden'); 
        if (elements.uploadWorkflowContainer) {
            elements.uploadWorkflowContainer.classList.remove('disabled-area');
            elements.uploadWorkflowContainer.classList.remove('hidden'); // Ensure IT IS NOT HIDDEN
            elements.uploadWorkflowContainer.style.opacity = '1';
            elements.uploadWorkflowContainer.style.pointerEvents = 'auto';
        }
        if (elements.importBtn) elements.importBtn.classList.add('hidden'); // Hide the big "Import" button
    } else {
        // Full reset (logout or initial state)
        if (elements.loginSection) elements.loginSection.classList.add('hidden');
        if (elements.uploadWorkflowContainer) {
            elements.uploadWorkflowContainer.classList.add('disabled-area');
            elements.uploadWorkflowContainer.classList.add('hidden'); // ENSURE IT IS HIDDEN
            elements.uploadWorkflowContainer.style.opacity = '0.5';
            elements.uploadWorkflowContainer.style.pointerEvents = 'none';
        }
        if (elements.importBtn) {
            elements.importBtn.classList.remove('hidden');
            elements.importBtn.textContent = '📤 Login and Import Template';
        }
    }

    if (elements.resultsSection) elements.resultsSection.classList.add('hidden');
    if (elements.progressBar) elements.progressBar.style.width = '0%';
    if (elements.progressText) elements.progressText.textContent = '0 / 0';
    if (elements.passCount) elements.passCount.textContent = '0';
    if (elements.failCount) elements.failCount.textContent = '0';
    if (elements.partialCount) elements.partialCount.textContent = '0';
    if (elements.partialStat) elements.partialStat.classList.add('hidden');
    if (elements.resultsTbody) elements.resultsTbody.innerHTML = '';
}

// Full Logout
function fullLogout() {
    authToken = null;
    currentEnvironment = null;
    currentTenant = null;

    // Reset Data
    resetState();

    // UI Updates
    if (elements.sessionContainer) elements.sessionContainer.classList.add('hidden');
    if (elements.loginComponentContainer) elements.loginComponentContainer.classList.remove('hidden');
    
    // Ensure Authentication section stays visible after logout
    if (elements.loginSection) elements.loginSection.classList.remove('hidden');

    // Disable Upload Area
    if (elements.uploadWorkflowContainer) {
        elements.uploadWorkflowContainer.classList.add('disabled-area');
        elements.uploadWorkflowContainer.style.opacity = '0.5';
        elements.uploadWorkflowContainer.style.pointerEvents = 'none';
    }

    // QA Data Setup (Master): keep its own button label after logout
    if (window.MasterFlow) window.MasterFlow.refresh();
}

// Template Definitions
const TEMPLATES = {


};



// DOM Elements
const elements = {
    dataNeededForSelect: document.getElementById('data-needed-for'),
    dataTypeSelect: document.getElementById('data-type-select'), // Hidden input
    scriptDisplay: document.getElementById('script-display'),
    scriptDropdown: document.getElementById('script-dropdown-container'),
    scriptMenu: document.getElementById('script-dropdown-menu'),
    scriptSearch: document.getElementById('script-search'),
    scriptSearchClear: document.getElementById('script-search-clear'),
    scriptList: document.getElementById('script-list'),

    // Tenant selector - only for script groups (registry "tenantConfig")
    tenantVariantGroup: document.getElementById('tenant-variant-group'),
    tenantVariantSelect: document.getElementById('tenant-variant-select'),
    tenantVariantLabel: document.getElementById('tenant-variant-label'),
    tenantVariantHint: document.getElementById('tenant-variant-hint'),

    // Optional steps - only for scripts declaring registry "optionalSteps"
    optionalStepsGroup: document.getElementById('optional-steps-group'),
    optionalStepsList: document.getElementById('optional-steps-list'),
    optionalStepsLabel: document.getElementById('optional-steps-label'),

    templateInfo: document.getElementById('template-info'),
    templateTypeName: document.getElementById('template-type-name'),
    templateColumns: document.getElementById('template-columns'),
    exportBtn: document.getElementById('export-btn'),
    importBtn: document.getElementById('import-btn'),
    loginSection: document.getElementById('login-section'),
    loginFormContainer: document.getElementById('login-form-container'),

    // Login elements replaced by component but we keep session container
    sessionContainer: document.getElementById('session-container'),
    sessionInfo: document.getElementById('session-info'),

    fileUploadArea: document.getElementById('file-upload-area'),
    fileUpload: document.getElementById('file-upload'),
    fileName: document.getElementById('file-name'),
    uploadLabel: document.querySelector('.upload-label'),
    executeBtn: document.getElementById('execute-btn'),
    resultsSection: document.getElementById('results-section'),
    consentBtn: document.getElementById('consent-btn'),
    consentModal: document.getElementById('consent-modal'),
    consentCheckbox: document.getElementById('consent-checkbox'),
    consentFeedback: document.getElementById('consent-feedback'),
    consentCancelBtn: document.getElementById('consent-cancel-btn'),
    consentSaveBtn: document.getElementById('consent-save-btn'),
    progressText: document.getElementById('progress-text'),
    progressBar: document.getElementById('progress-bar'),
    passCount: document.getElementById('pass-count'),
    failCount: document.getElementById('fail-count'),
    partialCount: document.getElementById('partial-count'),
    partialStat: document.getElementById('partial-stat'),
    executionTime: document.getElementById('execution-time'),
    downloadResultsBtn: document.getElementById('download-results-btn'),
    resultsTbody: document.getElementById('results-tbody'),
    // Boundary elements
    boundaryConfig: document.getElementById('boundary-config'),
    savedLocationSelect: document.getElementById('saved-location-select'),
    deleteLocationBtn: document.getElementById('delete-location-btn'),
    minLat: document.getElementById('min-lat'),
    maxLat: document.getElementById('max-lat'),
    minLong: document.getElementById('min-long'),
    maxLong: document.getElementById('max-long'),
    locationName: document.getElementById('location-name'),
    saveLocationBtn: document.getElementById('save-location-btn'),

    // Import Script Elements
    toggleImportLink: document.getElementById('toggle-import-section'),
    importScriptSection: document.getElementById('import-script-section'),
    importScriptFile: document.getElementById('import-script-file'),
    importScriptJson: document.getElementById('import-script-json'),
    cancelImportBtn: document.getElementById('cancel-import-btn'),
    confirmImportBtn: document.getElementById('confirm-import-btn'),

    // Workflow Container
    uploadWorkflowContainer: document.getElementById('upload-workflow-container'),
    loginComponentContainer: document.getElementById('login-component-container'),

    // Additional Attributes
    additionalAttributesSection: document.getElementById('additional-attributes-section'),
    enableAdditionalAttributes: document.getElementById('enable-additional-attributes'),
    additionalAttributesInputContainer: document.getElementById('additional-attributes-input-container'),
    additionalAttributesInput: document.getElementById('additional-attributes-input'),
    gdprSection: document.getElementById('gdpr-section'),
    isGdprTenant: document.getElementById('is-gdpr-tenant'),

    // Advanced Settings
    advancedSettingsSection: document.getElementById('advanced-settings-section'),
    groupBySelect: document.getElementById('group-by-select'),

    // Script Description
    scriptDescriptionContainer: document.getElementById('script-description-container'),
    scriptDescriptionText: document.getElementById('script-description-text'),

    // Area Audit V2 Elements
    v2SpecificConfig: document.getElementById('v2-specific-config'),
    v2AreaSize: document.getElementById('v2-area-size'),
    v2AreaUnit: document.getElementById('v2-area-unit'),
    v2LocationName: document.getElementById('v2-location-name'),
    v2ResolveBtn: document.getElementById('v2-resolve-btn'),
    // Start Row & Batch Size
    startRowInput: document.getElementById('start-row-input'),
    batchSizeInput: document.getElementById('batch-size-input'),
    batchSizeHint: document.getElementById('batch-size-hint'),
    batchSizeContainer: document.getElementById('batch-size-container')
};

// =============================================
// TEAM & DATA TYPE SELECTION
// =============================================

const TEAM_SCRIPTS = {
    cs_team: [],
    qa_team: []
};


// =============================================
// DYNAMIC SCRIPT LOADING
// =============================================
async function loadCustomScripts() {
    try {
        const res = await fetch('/api/scripts/custom', { cache: 'no-store' });
        const scripts = await res.json();

        console.log(`[LoadScripts] Fetched ${scripts.length} scripts`);

        scripts.forEach(script => {
            // Register Template
            // Use the filename (or a key) as the ID, ensuring it doesn't conflict
            const scriptKey = script.name.replace('.py', '');

            console.log(`[LoadScripts] Processing: ${scriptKey}, Team: ${script.team}`);

            let scriptCols = [];
            if (script.columns && script.columns.length > 0) {
                scriptCols = script.columns.map(c => ({
                    header: c.name,
                    key: c.name.toLowerCase().replace(/ /g, '_'),
                    required: c.type === 'Mandatory',
                    description: c.description
                }));
            } else if (script.expected_columns && script.expected_columns.length > 0) {
                scriptCols = script.expected_columns.map(c => ({
                    header: c,
                    key: c.toLowerCase().replace(/ /g, '_'),
                    required: true, // If explicitly expected in the array, we treat it as required
                    description: ""
                }));
            }

            TEMPLATES[scriptKey] = {
                name: script.display_name || script.name.replace('.py', ''),
                columns: scriptCols,
                description: script.description || "", // Store Description
                isCustom: true,
                filename: script.filename || script.name,
                requiresLogin: script.requiresLogin,
                allowAdditionalAttributes: script.allowAdditionalAttributes,
                additionalAttributes: script.additionalAttributes || [],
                isMultithreaded: script.isMultithreaded,
                groupByColumn: script.groupByColumn,
                groupByFillDown: script.groupByFillDown,
                batchSize: script.batchSize,
                allowLargeBatch: script.allowLargeBatch,
                enableGeofencing: script.enableGeofencing,
                outputConfig: script.outputConfig, // Pass outputConfig
                // Script group (one file per tenant); undefined for every normal script
                tenantConfig: script.tenantConfig,
                // User-selectable steps; undefined for every normal script
                optionalSteps: script.optionalSteps,
                // Declared input/output columns - used by _getOrderedSheet so declared
                // Status/Response/Name/Code columns are kept in the Excel export
                inputColumns: scriptCols,
                outputColumns: (script.outputColumns || [])
                    .map(c => typeof c === 'string' ? c : (c && (c.name || c.colName || c.header)))
                    .filter(c => c)
            };

            // Add to Team Lists
            // script.team should be 'QA' or 'CS' or 'Both'
            const team = (script.team || 'QA').toLowerCase();
            if (team.includes('qa') || team === 'both') {
                if (!TEAM_SCRIPTS.qa_team.includes(scriptKey)) {
                    TEAM_SCRIPTS.qa_team.push(scriptKey);
                }
            }
            if (team.includes('cs') || team === 'both') {
                if (!TEAM_SCRIPTS.cs_team.includes(scriptKey)) {
                    TEAM_SCRIPTS.cs_team.push(scriptKey);
                }
            }
        });

        console.log('Custom scripts loaded:', scripts.length);
        console.log('Teams:', JSON.stringify(TEAM_SCRIPTS, null, 2));

        // Re-render if team is selected
        if (elements.dataNeededForSelect && elements.dataNeededForSelect.value) {
            handleTeamSelection(elements.dataNeededForSelect.value);
        }

    } catch (e) {
        console.error('Failed to load custom scripts:', e);
    }
}

// Call on load
loadCustomScripts();

// =============================================
// REUSABLE SEARCHABLE DROPDOWN LOGIC
// =============================================
function setupSearchableDropdown(config) {
    const { display, menu, search, searchClear, list, hiddenInput, onSelect } = config;

    // Toggle Menu
    display.addEventListener('click', (e) => {
        if (display.classList.contains('disabled')) return;
        e.stopPropagation();
        // Close others if needed (optional)
        document.querySelectorAll('.custom-menu.show').forEach(m => {
            if (m !== menu) m.classList.remove('show');
        });
        menu.classList.toggle('show');
        if (menu.classList.contains('show')) {
            search.focus();
        }
    });

    // Search Filter
    search.addEventListener('input', (e) => {
        const term = e.target.value.toLowerCase();

        // Toggle Clear Icon
        if (term.length > 0) {
            searchClear.classList.add('visible');
        } else {
            searchClear.classList.remove('visible');
        }

        const items = list.querySelectorAll('.custom-item');
        items.forEach(item => {
            const text = item.textContent.toLowerCase();
            if (text.includes(term)) {
                item.style.display = 'block';
            } else {
                item.style.display = 'none';
            }
        });
    });

    // Clear Search
    if (searchClear) {
        searchClear.addEventListener('click', (e) => {
            e.stopPropagation();
            search.value = '';
            searchClear.classList.remove('visible');
            const items = list.querySelectorAll('.custom-item');
            items.forEach(item => item.style.display = 'block');
            search.focus();
        });
    }

    // Select Item (Event Delegation)
    list.addEventListener('click', (e) => {
        if (e.target.classList.contains('custom-item')) {
            const value = e.target.getAttribute('data-value');
            const text = e.target.textContent;

            // Update UI
            display.textContent = text;
            display.style.color = '#264554'; // Ensure text color is reset/correct
            hiddenInput.value = value;

            // Highlight selected
            list.querySelectorAll('.custom-item').forEach(item => item.classList.remove('selected'));
            e.target.classList.add('selected');

            // Hide menu
            menu.classList.remove('show');
            search.value = ''; // Reset search
            if (searchClear) searchClear.classList.remove('visible'); // Reset clear icon
            const items = list.querySelectorAll('.custom-item'); // Reset list visibility
            items.forEach(item => item.style.display = 'block');

            // Trigger callback
            if (typeof onSelect === 'function') {
                onSelect(value, text);
            }
        }
    });

    // Close on click outside
    document.addEventListener('click', (e) => {
        if (!display.contains(e.target) && !menu.contains(e.target)) {
            menu.classList.remove('show');
        }
    });
}

// Initialize Dropdowns
// Script Dropdown
setupSearchableDropdown({
    display: elements.scriptDisplay,
    menu: elements.scriptMenu,
    search: elements.scriptSearch,
    searchClear: elements.scriptSearchClear,
    list: elements.scriptList,
    hiddenInput: elements.dataTypeSelect,
    onSelect: (value) => {
        // Trigger existing logic
        handleScriptSelection(value);
    }
});

// Environment Dropdown Logic REMOVED (Handled by Component)

// Extracted function for populating scripts and handling UI based on team selection
function handleTeamSelection(team) {
    console.log(`[handleTeamSelection] Called with team: ${team}`);
    try {
        resetState(true);
        let availableScripts = TEAM_SCRIPTS[team] || [];
        console.log(`[handleTeamSelection] Found ${availableScripts.length} scripts for ${team}`);

        // Sort scripts by name
        availableScripts.sort((a, b) => {
            const nameA = TEMPLATES[a] ? TEMPLATES[a].name.toLowerCase() : '';
            const nameB = TEMPLATES[b] ? TEMPLATES[b].name.toLowerCase() : '';
            return nameA.localeCompare(nameB);
        });

        // Handle Environment Visibility based on Team
        if (team === 'cs_team') {
            if (loginComponent) {
                loginComponent.setEnvironment('Prod', true);
            }
        } else {
            if (loginComponent) {
                loginComponent.setEnvironment('QA1', false);
            }
        }

        // Clear list
        elements.scriptList.innerHTML = '';

        // Populate list
        availableScripts.forEach(scriptKey => {
            const template = TEMPLATES[scriptKey];
            if (template) {
                const li = document.createElement('li');
                li.classList.add('custom-item'); // UPDATED CLASS
                li.setAttribute('data-value', scriptKey);
                li.textContent = template.name;
                elements.scriptList.appendChild(li);
            }
        });

        // Enable Dropdown
        console.log('[handleTeamSelection] Enabling dropdown');
        elements.scriptDisplay.classList.remove('disabled');
        elements.scriptDisplay.textContent = 'Select Script';
        elements.dataTypeSelect.value = "";

        // Reset UI state
        elements.templateInfo.classList.add('hidden');
        elements.boundaryConfig.classList.add('hidden');
        elements.exportBtn.disabled = true;
        elements.importBtn.disabled = true;
        selectedDataType = null;
        hideTenantVariants();
        hideOptionalSteps();
        if (window.MasterFlow) window.MasterFlow.refresh();
    } catch (err) {
        console.error('[handleTeamSelection] Error:', err);
        alert('Error selecting team: ' + err.message);
    }
}

// Asset Reference Data Cache
let assetRefData = {
    farmers: [],
    soilTypes: [],
    irrigationTypes: []
};

// Tag Reference Data Cache
let tagRefData = [];

async function loadAssetReferenceData() {
    try {
        console.log('Loading asset reference data...');
        const query = `?environment=${currentEnvironment}&tenant=${currentTenant}`;
        const [farmers, soils, irrigations] = await Promise.all([
            fetch(`/api/data-generate/farmers-list${query}`, { headers: { 'Authorization': `Bearer ${authToken}` } }).then(r => r.json()),
            fetch(`/api/data-generate/soil-types${query}`, { headers: { 'Authorization': `Bearer ${authToken}` } }).then(r => r.json()),
            fetch(`/api/data-generate/irrigation-types${query}`, { headers: { 'Authorization': `Bearer ${authToken}` } }).then(r => r.json())
        ]);

        assetRefData.farmers = Array.isArray(farmers) ? farmers : [];
        assetRefData.soilTypes = Array.isArray(soils) ? soils : [];
        assetRefData.irrigationTypes = Array.isArray(irrigations) ? irrigations : [];
        console.log('Asset reference data loaded');
    } catch (e) {
        console.error('Failed to load reference data', e);
        throw new Error('Failed to load reference data: ' + e.message);
    }
}


if (elements.dataNeededForSelect) {
    elements.dataNeededForSelect.addEventListener('change', (e) => {
        handleTeamSelection(e.target.value);
    });
}

// Initialize
function init() {
    // Load Env URLs
    loadEnvUrls();

    // Load Scripts
    loadCustomScripts();
    loadSavedLocations();

    // If team is already selected, populate scripts
    if (elements.dataNeededForSelect && elements.dataNeededForSelect.value) {
        handleTeamSelection(elements.dataNeededForSelect.value);
    }
}
init();

// Additional Attributes Toggle Listener
if (elements.enableAdditionalAttributes) {
    elements.enableAdditionalAttributes.addEventListener('change', (e) => {
        if (e.target.checked) {
            elements.additionalAttributesInputContainer.classList.remove('hidden');
        } else {
            elements.additionalAttributesInputContainer.classList.add('hidden');
        }
    });
}

// =============================================
// SCRIPT GROUPS: TENANTS AND OPTIONAL STEPS
// Two registry keys, both opt-in. A script declaring neither is untouched:
//   "tenantConfig"  - one script FILE per tenant, same flow and same steps,
//                     only the payload attributes differ. The tenant picked
//                     here decides which file /api/scripts/execute runs.
//   "optionalSteps" - steps the user ticks. NEVER ticked by default: an
//                     unticked step is not run (the script reports Skipped),
//                     its columns are left out of the downloaded template and
//                     are not required on import.
// See SOP/DEFORESTATION_DATA_CREATION_SOP.md
// =============================================
let selectedTenantVariant = null;
let selectedOptionalSteps = [];

function _tenantVariantColumns(cols) {
    return (cols || []).map(c => ({
        header: c.name,
        key: String(c.name || '').toLowerCase().replace(/ /g, '_'),
        required: c.type === 'Mandatory',
        description: c.description
    }));
}

function getTenantVariants(template) {
    const config = template && template.tenantConfig;
    const variants = (config && Array.isArray(config.variants))
        ? config.variants.filter(v => v && v.filename)
        : [];
    return variants.length ? variants : null;
}

function getOptionalSteps(template) {
    const steps = (template && Array.isArray(template.optionalSteps))
        ? template.optionalSteps.filter(s => s && s.key)
        : [];
    return steps.length ? steps : null;
}

// The columns the page works with = the active tenant's columns MINUS the
// columns of every step that is not ticked. Drives the template download,
// the template info panel and the upload validation.
function resolveScriptColumns(template) {
    if (!template) return;
    if (!template.__allColumns) {
        template.__allColumns = template.columns || [];
        template.__allOutputColumns = template.outputColumns;
    }
    const all = template.__tenantColumns || template.__allColumns;

    const dropped = new Set();
    (getOptionalSteps(template) || []).forEach(step => {
        if (selectedOptionalSteps.indexOf(step.key) === -1) {
            (step.columns || []).forEach(c => dropped.add(c));
        }
    });

    template.columns = dropped.size ? all.filter(c => !dropped.has(c.header)) : all.slice();
    template.inputColumns = template.columns;
    if (elements.templateColumns && elements.templateInfo && !elements.templateInfo.classList.contains('hidden')) {
        elements.templateColumns.innerHTML = template.columns
            .map(col => `<li><strong>${col.header}</strong>${col.required ? ' (required)' : ''}</li>`)
            .join('');
    }
}

// ---- tenants ----------------------------------------------------------
function hideTenantVariants() {
    selectedTenantVariant = null;
    if (elements.tenantVariantGroup) elements.tenantVariantGroup.classList.add('hidden');
    if (elements.tenantVariantSelect) elements.tenantVariantSelect.innerHTML = '';
    if (elements.tenantVariantHint) elements.tenantVariantHint.textContent = '';
}

function applyTenantVariant(template, variant) {
    selectedTenantVariant = variant || null;
    if (!template || !variant) return;

    if (!template.__allColumns) {
        template.__allColumns = template.columns || [];
        template.__allOutputColumns = template.outputColumns;
        template.__allGroupByColumn = template.groupByColumn;
    }
    // A tenant may declare its own columns; otherwise the group's columns stand.
    template.__tenantColumns = variant.columns ? _tenantVariantColumns(variant.columns) : template.__allColumns;
    template.outputColumns = variant.outputColumns || template.__allOutputColumns;
    // Each tenant keys its farmer differently (farmer code, farmer name, ...), so
    // the column rows are grouped by is the tenant's, when it declares one.
    template.groupByColumn = variant.groupByColumn || template.__allGroupByColumn;
    resolveScriptColumns(template);

    if (elements.tenantVariantHint) elements.tenantVariantHint.textContent = variant.description || '';
    console.log(`[Tenant] ${variant.tenant || variant.filename} -> ${variant.filename}`);
}

function setupTenantVariants(template) {
    hideTenantVariants();
    const variants = getTenantVariants(template);
    if (!variants || !elements.tenantVariantSelect || !elements.tenantVariantGroup) return;

    const config = template.tenantConfig || {};
    if (elements.tenantVariantLabel) {
        elements.tenantVariantLabel.textContent = `${config.label || 'Tenant'} *`;
    }

    elements.tenantVariantSelect.innerHTML = '';
    variants.forEach(v => {
        const option = document.createElement('option');
        option.value = v.tenant || v.filename;
        option.textContent = v.tenant || v.filename;
        elements.tenantVariantSelect.appendChild(option);
    });

    const wanted = config.default || (variants[0].tenant || variants[0].filename);
    const chosen = variants.find(v => (v.tenant || v.filename) === wanted) || variants[0];
    elements.tenantVariantSelect.value = chosen.tenant || chosen.filename;
    elements.tenantVariantGroup.classList.remove('hidden');
    applyTenantVariant(template, chosen);
}

function tenantScriptFilename() {
    return (selectedTenantVariant && selectedTenantVariant.filename) || null;
}

if (elements.tenantVariantSelect) {
    elements.tenantVariantSelect.addEventListener('change', (e) => {
        const template = TEMPLATES[selectedDataType];
        const variants = getTenantVariants(template);
        if (!variants) return;
        const chosen = variants.find(v => (v.tenant || v.filename) === e.target.value);
        if (chosen) applyTenantVariant(template, chosen);
    });
}

// ---- optional steps ---------------------------------------------------
function hideOptionalSteps() {
    selectedOptionalSteps = [];
    if (elements.optionalStepsGroup) elements.optionalStepsGroup.classList.add('hidden');
    if (elements.optionalStepsList) elements.optionalStepsList.innerHTML = '';
}

function toggleOptionalStep(key, on) {
    selectedOptionalSteps = selectedOptionalSteps.filter(k => k !== key);
    if (on) selectedOptionalSteps.push(key);
    resolveScriptColumns(TEMPLATES[selectedDataType]);
    console.log(`[Steps] selected: ${selectedOptionalSteps.join(', ') || 'none'}`);
}

function setupOptionalSteps(template) {
    hideOptionalSteps();   // always starts unticked
    const steps = getOptionalSteps(template);
    if (!steps || !elements.optionalStepsList || !elements.optionalStepsGroup) {
        resolveScriptColumns(template);
        return;
    }

    steps.forEach(step => {
        const row = document.createElement('div');
        row.style.margin = '0.2rem 0';

        const box = document.createElement('input');
        box.type = 'checkbox';
        box.id = `optional-step-${step.key}`;
        box.checked = false;
        box.addEventListener('change', () => toggleOptionalStep(step.key, box.checked));

        const label = document.createElement('label');
        label.htmlFor = box.id;
        label.style.fontSize = '0.8rem';
        label.style.marginLeft = '0.4rem';
        const adds = (step.columns || []).join(', ');
        label.textContent = `${step.label || step.key}${adds ? ` (adds: ${adds})` : ''}`;

        row.appendChild(box);
        row.appendChild(label);
        elements.optionalStepsList.appendChild(row);
    });

    elements.optionalStepsGroup.classList.remove('hidden');
    resolveScriptColumns(template);
}

function optionalStepsForRun(template) {
    return getOptionalSteps(template) ? selectedOptionalSteps.slice() : null;
}

async function handleScriptSelection(value) {
    resetState(true);
    if (elements.executeBtn) elements.executeBtn.disabled = true;
    selectedDataType = value;

    // REFACTOR: Sync with Live Metadata first
    try {
        // Resolve Filename from Template if possible
        let filenameForSync = value;
        const potentialTemplate = TEMPLATES[value];
        if (potentialTemplate && potentialTemplate.filename) {
            filenameForSync = potentialTemplate.filename;
        }
        await syncTemplateWithLiveMeta(filenameForSync);
    } catch (e) { console.warn("Live Sync failed, falling back to registry.", e); }

    const template = TEMPLATES[selectedDataType];

    // Script groups (e.g. Deforestation Data Creation): optional steps first
    // (always unticked), then the Tenant list. No-op for every script that
    // declares neither "optionalSteps" nor "tenantConfig".
    setupOptionalSteps(template);
    setupTenantVariants(template);

    // Show Description
    if (template && template.description) {
        if (elements.scriptDescriptionContainer) {
            elements.scriptDescriptionContainer.classList.remove('hidden');
            elements.scriptDescriptionText.textContent = template.description;
        }
    } else {
        if (elements.scriptDescriptionContainer) {
            elements.scriptDescriptionContainer.classList.add('hidden');
            elements.scriptDescriptionText.textContent = '';
        }
    }

    // Show/hide boundary config based on type
    // Updated to match filename-derived keys (underscores) and remove team restriction
    const needsBoundary = (
        selectedDataType === 'Generate_Coordinates' ||
        selectedDataType === 'Generate Coordinates' ||
        selectedDataType === 'Area Audit V2' ||
        selectedDataType === 'Area_Audit_V2.py'
    );

    if (needsBoundary) {
        elements.boundaryConfig.classList.remove('hidden');
    } else {
        elements.boundaryConfig.classList.add('hidden');
    }

    // Reset Additional Attributes UI
    if (elements.additionalAttributesSection) elements.additionalAttributesSection.classList.add('hidden');
    if (elements.enableAdditionalAttributes) elements.enableAdditionalAttributes.checked = false;
    if (elements.additionalAttributesInputContainer) elements.additionalAttributesInputContainer.classList.add('hidden');
    if (elements.additionalAttributesInput) elements.additionalAttributesInput.value = '';

    // Reset GDPR UI
    if (elements.gdprSection) elements.gdprSection.classList.add('hidden');
    if (elements.isGdprTenant) elements.isGdprTenant.checked = false;

    // Show/Hide Attributes based on Template Metadata
    if (template && template.allowAdditionalAttributes) {
        if (elements.additionalAttributesSection) elements.additionalAttributesSection.classList.remove('hidden');
    }

    // Show/Hide GDPR for Create Farmer
    // We check via filename relative to the converted name
    if (value === 'Create_Farmer.py' || (template && template.name && template.name.includes('Create_Farmer'))) {
        if (elements.gdprSection) elements.gdprSection.classList.remove('hidden');
    }

    // Show template info for types other than coordinates
    if (template && selectedDataType !== 'coordinates') {
        elements.templateTypeName.textContent = template.name;
        elements.templateColumns.innerHTML = template.columns
            .map(col => `<li><strong>${col.header}</strong>${col.required ? ' (required)' : ''}</li>`)
            .join('');
        elements.templateInfo.classList.remove('hidden');
    } else {
        elements.templateInfo.classList.add('hidden');
    }

    // Dynamic File Format Hint & Login Requirement
    const isGeoJsonConverter = selectedDataType === 'GeoJson_To_Excel_Converter' || (template && template.filename === 'GeoJson_To_Excel_Converter.py');
    const noLoginRequired = template && template.requiresLogin === false;

    if (isGeoJsonConverter) {
        if (elements.fileName) elements.fileName.textContent = 'Supported formats: .xlsx, .xls, .json, .geojson (Recommended for large datasets)';
        if (elements.fileUpload) elements.fileUpload.setAttribute('accept', '.xlsx, .xls, .json, .geojson');
        if (elements.uploadLabel) elements.uploadLabel.textContent = '📂 Choose File (Excel, JSON or GeoJSON)';
    } else {
        if (elements.fileName) elements.fileName.textContent = 'Supported formats: .xlsx, .xls';
        if (elements.fileUpload) elements.fileUpload.setAttribute('accept', '.xlsx, .xls');
        if (elements.uploadLabel) elements.uploadLabel.textContent = '📂 Choose Excel File';
    }

    if (noLoginRequired) {
        if (elements.importBtn) {
            elements.importBtn.disabled = false;
            elements.importBtn.textContent = '📤 Import Template';
        }
        // Show upload area immediately for non-login scripts
        if (elements.loginSection) elements.loginSection.classList.remove('hidden');
        if (elements.loginComponentContainer) elements.loginComponentContainer.classList.add('hidden');
        if (elements.uploadWorkflowContainer) {
            elements.uploadWorkflowContainer.classList.remove('disabled-area');
            elements.uploadWorkflowContainer.classList.remove('hidden'); // SHOW IT
            elements.uploadWorkflowContainer.style.opacity = '1';
            elements.uploadWorkflowContainer.style.pointerEvents = 'auto';
        }
    } else {
        if (elements.loginComponentContainer) elements.loginComponentContainer.classList.remove('hidden');
        // Standard flow handles enabling via login
    }

    // Show/Hide Dynamic Geofencing Section based on Template Metadata
    const targetLocationSection = document.getElementById('target-location-section');
    if (targetLocationSection) {
        if (template && template.enableGeofencing) {
            targetLocationSection.classList.remove('hidden');
            targetLocationSection.style.display = 'block'; // Ensure it's visible
        } else {
            targetLocationSection.classList.add('hidden');
            targetLocationSection.style.display = 'none';
        }
    }

    // --- AREA AUDIT V2 VISIBILITY ---
    if (elements.v2SpecificConfig) {
        // Check filename or friendly name
        const isV2 = value === 'Area_Audit_V2.py' || (template && template.name === 'Area Audit V2');

        if (isV2) {
            elements.v2SpecificConfig.classList.remove('hidden');
            // Ensure parent boundary config is visible
            elements.boundaryConfig.classList.remove('hidden');

            // Hide standard geofence wrapper if it exists (but likely overlaps with boundaryConfig)
            // If targetLocationSection is distinct, hide it. 
            // In our case, boundaryConfig IS the container for inputs.
        } else {
            elements.v2SpecificConfig.classList.add('hidden');
        }
    }

    // Enable buttons if template exists
    if (template) {
        elements.exportBtn.disabled = false;
        elements.importBtn.disabled = false;

        // Populate "Group By" Dropdown with columns
        if (elements.groupBySelect && elements.advancedSettingsSection) {
            elements.advancedSettingsSection.classList.remove('hidden');
            elements.groupBySelect.innerHTML = '<option value="">None (Sequential Batching)</option>';

            if (template.columns && template.columns.length > 0) {
                template.columns.forEach(col => {
                    const option = document.createElement('option');
                    option.value = col.header; // Use exact header name
                    option.textContent = col.header;
                    elements.groupBySelect.appendChild(option);
                });
            }

            // Auto-select if configured
            if (template.groupByColumn) {
                elements.groupBySelect.value = template.groupByColumn;
                if (!elements.groupBySelect.value) {
                    const match = Array.from(elements.groupBySelect.options).find(opt => opt.value.toLowerCase() === template.groupByColumn.toLowerCase());
                    if (match) elements.groupBySelect.value = match.value;
                }
            }
        }

        // Handle Batch Size logic
        if (elements.batchSizeInput) {
            const maxBatch = template.allowLargeBatch ? 10000 : 100;
            elements.batchSizeInput.max = maxBatch;
            elements.batchSizeInput.value = template.batchSize || 1;
            
            if (elements.batchSizeHint) {
                elements.batchSizeHint.textContent = `Max: ${maxBatch}.`;
            }

            // Show batch size only if batch processing is enabled (batchSize > 1) and not multithreaded
            if (template.isMultithreaded) {
                elements.batchSizeInput.disabled = true;
                if (elements.batchSizeContainer) {
                    elements.batchSizeContainer.style.display = 'none';
                }
            } else if (template.batchSize && template.batchSize > 1) {
                elements.batchSizeInput.disabled = false;
                if (elements.batchSizeContainer) {
                    elements.batchSizeContainer.style.display = 'block';
                }
            } else {
                elements.batchSizeInput.disabled = true;
                if (elements.batchSizeContainer) {
                    elements.batchSizeContainer.style.display = 'none';
                }
            }

            // Enforce limit listener
            elements.batchSizeInput.oninput = function() {
                const val = parseInt(this.value);
                if (val > maxBatch) {
                    showToast(`Max batch size is ${maxBatch} for this script.`, 'error');
                    this.value = maxBatch;
                }
            };
        }
    } else {
        elements.exportBtn.disabled = true;
        elements.importBtn.disabled = true;
        if (elements.advancedSettingsSection) elements.advancedSettingsSection.classList.add('hidden');
    }

    // QA Data Setup (Master): show its custom form instead of the Excel flow
    if (window.MasterFlow) window.MasterFlow.refresh();
}

// =============================================
// SAVED LOCATIONS MANAGEMENT
// =============================================
async function loadSavedLocations() {
    try {
        const res = await fetch('/api/saved-locations');
        savedLocations = await res.json();
    } catch (e) {
        console.error('Failed to load saved locations', e);
        savedLocations = [];
    }
    renderSavedLocations();
}

async function saveSavedLocations() {
    try {
        await fetch('/api/saved-locations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(savedLocations)
        });
    } catch (e) {
        console.error('Failed to save locations', e);
    }
}

function renderSavedLocations() {
    if (!elements.savedLocationSelect) return;

    // Clear existing dynamic options (keep only the first static placeholder option)
    while (elements.savedLocationSelect.options.length > 1) {
        elements.savedLocationSelect.remove(1);
    }

    savedLocations.forEach((loc, index) => {
        const option = document.createElement('option');
        option.value = index;
        option.textContent = loc.name;
        elements.savedLocationSelect.appendChild(option);
    });
}

// Track the last rendered index to enable progressive rendering
let lastRenderedIndex = 0;

function renderExecutionResults() {
    const table = document.querySelector('.results-table');
    const thead = table.querySelector('thead');
    const tbody = elements.resultsTbody;

    if (executionResults.length === 0) {
        tbody.innerHTML = '';
        thead.innerHTML = `<tr><th>Row</th><th>Name</th><th>Code</th><th>Status</th><th>Response</th></tr>`;
        lastRenderedIndex = 0;
        return;
    }

    // Check if Dynamic UI is enabled for this script
    const template = TEMPLATES[selectedDataType];
    const isDynamic = template && template.outputConfig && template.outputConfig.isDynamicUI;

    // Only render new results (from lastRenderedIndex onwards)
    const newResults = executionResults.slice(lastRenderedIndex);

    if (newResults.length === 0) {
        return; // Nothing new to render
    }

    if (isDynamic) {
        // --- DYNAMIC MODE (New Scripts) ---
        const sample = executionResults[0];
        const internalKeys = ['row', 'status', 'response', 'API response', 'API_Response'];

        // Use UI Mapping if available
        let dataKeys = [];
        const uiMap = template.outputConfig.uiMapping;
        if (uiMap && Array.isArray(uiMap) && uiMap.length > 0) {
            dataKeys = uiMap.map(m => m.colName).filter(c => c);
        } else {
            // Fallback
            dataKeys = Object.keys(sample).filter(k =>
                !internalKeys.includes(k) &&
                !internalKeys.includes(k.toLowerCase()) &&
                k !== 'name' && k !== 'code'
            );
        }

        // Build Header (only if first batch)
        if (lastRenderedIndex === 0) {
            let headerHTML = '<tr><th>Row</th>';
            dataKeys.forEach(k => headerHTML += `<th>${k}</th>`);
            headerHTML += '</tr>';
            thead.innerHTML = headerHTML;
        }

        // Render only NEW results
        newResults.forEach((row, relativeIndex) => {
            const absoluteIndex = lastRenderedIndex + relativeIndex;
            const tr = document.createElement('tr');

            // 1. Row
            const tdIndex = document.createElement('td');
            tdIndex.textContent = row.row || (absoluteIndex + 1);
            tr.appendChild(tdIndex);

            // 2. Data Columns (Dynamic)
            dataKeys.forEach(k => {
                const td = document.createElement('td');
                const val = row[k];
                const kLower = k.toLowerCase();

                if (kLower === 'status' || (template && template.outputConfig && template.outputConfig.passCriteria && template.outputConfig.passCriteria.column && k === template.outputConfig.passCriteria.column)) {
                    // Status Styling
                    const statusVal = val || 'Unknown';
                    td.textContent = statusVal;
                    
                    const statusEval = evaluateRowStatus(row, template);
                    if (statusEval.isPass) {
                        td.classList.add('status-pass');
                    } else if (statusEval.isPartial) {
                        td.classList.add('status-partial');
                    } else if (statusEval.isFail) {
                        td.classList.add('status-fail');
                    } else {
                        td.classList.add('status-pending');
                    }
                } else if (kLower === 'response' || kLower === 'api response' || kLower === 'api_response') {
                    // Response Styling
                    const respVal = (val !== undefined && val !== null) ? val : '';
                    td.textContent = respVal;
                    td.title = respVal;
                } else {
                    // Default
                    td.textContent = (val !== undefined && val !== null) ? val : '-';
                }
                tr.appendChild(td);
            });

            tbody.appendChild(tr);
        });

    } else {
        // --- LEGACY MODE (Old Scripts) ---

        // Build Header (only if first batch)
        if (lastRenderedIndex === 0) {
            thead.innerHTML = `<tr><th>Row</th><th>Name</th><th>Code</th><th>Status</th><th>Response</th></tr>`;
        }

        // Render only NEW results
        newResults.forEach((row, relativeIndex) => {
            const absoluteIndex = lastRenderedIndex + relativeIndex;
            const tr = document.createElement('tr');

            const tdIndex = document.createElement('td');
            tdIndex.textContent = row.row || (absoluteIndex + 1);
            tr.appendChild(tdIndex);

            const tdName = document.createElement('td');
            tdName.textContent = row.name || '-';
            tr.appendChild(tdName);

            const tdCode = document.createElement('td');
            tdCode.textContent = row.code || '-';
            tr.appendChild(tdCode);

            const tdStatus = document.createElement('td');
            let statusVal = row.status || row.Status || 'Unknown';
            tdStatus.textContent = statusVal;
            const lowerStatus = String(statusVal).toLowerCase();
            if (lowerStatus === 'success' || lowerStatus === 'pass' || lowerStatus === 'passed') {
                tdStatus.classList.add('status-pass');
            } else if (lowerStatus.startsWith('fail') || lowerStatus.includes('error')) {
                tdStatus.classList.add('status-fail');
            } else {
                tdStatus.classList.add('status-pending');
            }
            tr.appendChild(tdStatus);

            const tdResponse = document.createElement('td');
            const respVal = row.response || row['API response'] || row.API_Response || '';
            tdResponse.textContent = respVal;
            tdResponse.title = respVal;
            tr.appendChild(tdResponse);

            tbody.appendChild(tr);
        });
    }

    // Update the last rendered index
    lastRenderedIndex = executionResults.length;

    // Sync filter if active (show/hide rows based on current filter state)
    if (activeResultsFilter) {
        activeResultsFilter.sync();
    }
}

// Saved location selection
if (elements.savedLocationSelect) {
    elements.savedLocationSelect.addEventListener('change', (e) => {
        const index = e.target.value;
        if (index !== '') {
            const loc = savedLocations[parseInt(index)];
            elements.minLat.value = loc.minLat;
            elements.maxLat.value = loc.maxLat;
            elements.minLong.value = loc.minLong;
            elements.maxLong.value = loc.maxLong;
            elements.deleteLocationBtn.classList.remove('hidden');
        } else {
            elements.minLat.value = '';
            elements.maxLat.value = '';
            elements.minLong.value = '';
            elements.maxLong.value = '';
            elements.deleteLocationBtn.classList.add('hidden');
        }
    });
}

// Save location button
if (elements.saveLocationBtn) {
    elements.saveLocationBtn.addEventListener('click', () => {
        const name = elements.locationName.value.trim();
        const minLat = parseFloat(elements.minLat.value);
        const maxLat = parseFloat(elements.maxLat.value);
        const minLong = parseFloat(elements.minLong.value);
        const maxLong = parseFloat(elements.maxLong.value);

        if (!name) {
            alert('Please enter a name for this location');
            return;
        }
        if (isNaN(minLat) || isNaN(maxLat) || isNaN(minLong) || isNaN(maxLong)) {
            alert('Please fill in all boundary values');
            return;
        }

        savedLocations.push({ name, minLat, maxLat, minLong, maxLong });
        saveSavedLocations();
        // Update both text and UI
        // Actually loadSavedLocations re-renders everything
        loadSavedLocations();
        alert('Location saved!');
        elements.locationName.value = '';
    });
}

// Delete location button
if (elements.deleteLocationBtn) {
    elements.deleteLocationBtn.addEventListener('click', () => {
        const index = elements.savedLocationSelect.value;
        if (index !== '') {
            if (confirm('Delete this saved location?')) {
                savedLocations.splice(parseInt(index), 1);
                saveSavedLocations();
                loadSavedLocations();
                elements.minLat.value = '';
                elements.maxLat.value = '';
                elements.minLong.value = '';
                elements.maxLong.value = '';
                elements.deleteLocationBtn.classList.add('hidden');
                alert('Location deleted');
            }
        }
    });
}

// =============================================
// FILE UPLOAD & PROCESSING
// =============================================

if (elements.fileUpload) {
    elements.fileUpload.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
            elements.fileName.textContent = file.name;
            elements.executeBtn.disabled = true; // Wait for processing
            elements.executeBtn.textContent = '⏳ Processing File...';
            processFile(file);
        }
    });
}

function validateTemplate(data, template, fileHeaders = []) {
    if (!template || !template.columns || template.columns.length === 0) {
        return { isValid: true, missingColumns: [] }; // No specific columns to validate
    }

    // Get mandatory columns
    const mandatoryCols = template.columns.filter(c => c.required).map(c => c.header);
    if (mandatoryCols.length === 0) return { isValid: true, missingColumns: [] };

    // Standardize file headers for comparison (trim and lowercase)
    const normalizedFileHeaders = fileHeaders.map(h => String(h || '').trim().toLowerCase());
    
    // Find missing mandatory columns
    const missing = mandatoryCols.filter(req => {
        const normalizedReq = String(req || '').trim().toLowerCase();
        return !normalizedFileHeaders.includes(normalizedReq);
    });

    return {
        isValid: missing.length === 0,
        missingColumns: missing
    };
}

function processFile(file) {
    const isJson = file.name.toLowerCase().endsWith('.json') || file.name.toLowerCase().endsWith('.geojson');
    const reader = new FileReader();

    reader.onload = (e) => {
        try {
            const template = TEMPLATES[selectedDataType] || {};
            if (isJson) {
                // Handling Direct JSON/GeoJSON Upload
                const text = e.target.result;
                const jsonContent = JSON.parse(text);
                // Wrap in a virtual row that the script expects
                uploadedData = [{ "GeoJSON_Data": jsonContent }];
                console.log('Processed JSON/GeoJSON File Data (Virtual Row Created)');
                
                // For JSON, use the keys as headers
                const fileHeaders = Object.keys(uploadedData[0]);
                const validation = validateTemplate(uploadedData, template, fileHeaders);
                
                if (elements.fileName) {
                    if (validation.isValid) {
                        elements.fileName.innerHTML = `
                            <div style="font-weight: 500; color: #264554; margin-bottom: 4px;">${file.name}</div>
                            <div style="color: #10b981; font-size: 0.8rem; display: flex; align-items: center; gap: 4px;">
                                <span>✔️</span> File validated: 1 record found
                            </div>
                        `;
                    } else {
                        elements.fileName.innerHTML = `
                            <div style="font-weight: 500; color: #264554; margin-bottom: 8px;">${file.name}</div>
                            <div style="background: #fff5f5; border: 1px solid #feb2b2; border-radius: 6px; padding: 10px; text-align: left;">
                                <div style="color: #c53030; font-weight: 700; font-size: 0.85rem; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                                    <span>⚠️</span> Wrong Template Detected
                                </div>
                                <div style="color: #742a2a; font-size: 0.8rem; line-height: 1.4;">
                                    <strong>Missing Mandatory Columns:</strong> ${validation.missingColumns.join(', ')}
                                </div>
                            </div>
                        `;
                        elements.executeBtn.disabled = true;
                        elements.executeBtn.textContent = '🚀 Execute Data Creation';
                        return; // Stop processing
                    }
                }
            } else {
                // Standard Excel Upload
                const data = new Uint8Array(e.target.result);
                const workbook = XLSX.read(data, { type: 'array' });
                const sheetName = workbook.SheetNames[0];
                const sheet = workbook.Sheets[sheetName];
                
                // --- ROBUST HEADER DETECTION ---
                // Get ALL headers from row 1, skipping empty data cells logic
                const rowsRaw = XLSX.utils.sheet_to_json(sheet, { header: 1 });
                const fileHeaders = rowsRaw.length > 0 ? rowsRaw[0] : [];
                
                uploadedData = XLSX.utils.sheet_to_json(sheet);
                console.log('Processed Excel File Data:', uploadedData);
                console.log('Detected Headers:', fileHeaders);

                // Validation using extracted headers
                const validation = validateTemplate(uploadedData, template, fileHeaders);
                if (elements.fileName) {
                    if (validation.isValid) {
                        const count = uploadedData.length;
                        elements.fileName.innerHTML = `
                            <div style="font-weight: 500; color: #264554; margin-bottom: 4px;">${file.name}</div>
                            <div style="color: #10b981; font-size: 0.8rem; display: flex; align-items: center; gap: 4px;">
                                <span>✔️</span> File validated: ${count} records found
                            </div>
                        `;
                    } else {
                        elements.fileName.innerHTML = `
                            <div style="font-weight: 500; color: #264554; margin-bottom: 8px;">${file.name}</div>
                            <div style="background: #fff5f5; border: 1px solid #feb2b2; border-radius: 6px; padding: 10px; text-align: left;">
                                <div style="color: #c53030; font-weight: 700; font-size: 0.85rem; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                                    <span>⚠️</span> Wrong Template Detected
                                </div>
                                <div style="color: #742a2a; font-size: 0.8rem; line-height: 1.4;">
                                    <strong>Missing Mandatory Columns:</strong> ${validation.missingColumns.join(', ')}
                                </div>
                            </div>
                        `;
                        elements.executeBtn.disabled = true;
                        elements.executeBtn.textContent = '🚀 Execute Data Creation';
                        return; // Stop processing
                    }
                }
            }

            // ONLY ENABLE IF DATA IS VALID AND PRESENT
            if (uploadedData && uploadedData.length > 0) {
                const count = uploadedData.length;
                if (count > 10) {
                    if (elements.consentBtn) {
                        elements.consentBtn.style.display = 'block';
                        if (isPreReqChecked) {
                            elements.consentBtn.textContent = 'Consent Accepted ✅';
                            elements.consentBtn.classList.add('accepted');
                            elements.executeBtn.disabled = false;
                        } else {
                            elements.consentBtn.textContent = '📝 Acknowledge Bulk Execution Pre-requisites';
                            elements.consentBtn.classList.remove('accepted');
                            elements.executeBtn.disabled = true;
                        }
                    } else {
                        elements.executeBtn.disabled = false;
                    }
                } else {
                    if (elements.consentBtn) {
                        elements.consentBtn.style.display = 'none';
                    }
                    elements.executeBtn.disabled = false;
                }
                elements.executeBtn.textContent = '🚀 Execute Data Creation';
            } else {
                if (elements.consentBtn) {
                    elements.consentBtn.style.display = 'none';
                }
                elements.executeBtn.disabled = true;
            }
        } catch (error) {
            console.error('Error processing file:', error);
            alert(`Error processing file. Please ensure it is a valid ${isJson ? 'JSON' : 'Excel'} file.`);
            if (elements.fileName) {
                elements.fileName.innerHTML = `
                    <div style="color: #c53030; font-weight: 600; font-size: 0.85rem; display: flex; align-items: center; gap: 6px;">
                        <span>❌</span> Error processing file
                    </div>
                `;
            }
            if (elements.executeBtn) {
                elements.executeBtn.disabled = true;
                elements.executeBtn.textContent = '🚀 Execute Data Creation';
            }
        }
    };

    if (isJson) {
        reader.readAsText(file);
    } else {
        reader.readAsArrayBuffer(file);
    }
}



// =============================================
// XLSX DOWNLOAD HELPER (used by ResultsFilter.onDownload)
// =============================================
function _getOrderedSheet(exportData, template) {
    if (!template) {
        return XLSX.utils.json_to_sheet(exportData);
    }
    const inputCols = (template.inputColumns || []).map(c => typeof c === 'string' ? c : (c.name || c.header)).filter(c => c);
    // Declared output columns + the "Excel Output Definition" (outputConfig.excelMapping), read at
    // export time so a live-meta outputConfig override is respected
    const outputCols = (template.outputColumns || []).filter(c => c);
    const excelMapping = (template.outputConfig && Array.isArray(template.outputConfig.excelMapping))
        ? template.outputConfig.excelMapping : [];
    excelMapping.forEach(m => {
        const col = m && m.colName;
        if (col && !outputCols.includes(col)) outputCols.push(col);
    });

    const excludedKeys = ['Response', 'response', 'Status', 'status', 'Code', 'code', 'Name', 'name'];
    
    const filteredData = exportData.map(row => {
        const cleanRow = {};
        Object.keys(row).forEach(k => {
            if (inputCols.includes(k) || outputCols.includes(k) || !excludedKeys.includes(k)) {
                cleanRow[k] = row[k];
            }
        });
        return cleanRow;
    });

    // Collect all keys present in filteredData
    const allKeysInRow = new Set();
    filteredData.forEach(row => {
        Object.keys(row).forEach(k => {
            if (k !== 'row') {
                allKeysInRow.add(k);
            }
        });
    });

    // Order final headers dynamically
    const finalHeaders = [];
    inputCols.forEach(c => {
        if (allKeysInRow.has(c)) {
            finalHeaders.push(c);
            allKeysInRow.delete(c);
        }
    });
    // Result columns (Status/Response) go last, after additional attributes; other declared
    // output columns keep their position. A result column that is also an input column was placed above.
    const RESULT_COLS = ['status', 'response'];
    const resultHeaders = [];
    outputCols.forEach(c => {
        if (allKeysInRow.has(c)) {
            if (RESULT_COLS.includes(String(c).toLowerCase())) resultHeaders.push(c);
            else finalHeaders.push(c);
            allKeysInRow.delete(c);
        }
    });

    // Leftover keys (like dynamic/additional attributes uploaded by user)
    const leftoverKeys = Array.from(allKeysInRow);
    finalHeaders.push(...leftoverKeys);
    finalHeaders.push(...resultHeaders);

    return XLSX.utils.json_to_sheet(filteredData, { header: finalHeaders });
}

// XLSX DOWNLOAD HELPER (used by ResultsFilter.onDownload)
function _doXlsxDownload(data, baseFilename) {
    if (!data || data.length === 0) return;
    const template = TEMPLATES[selectedDataType];

    const exportData = data.map(r => {
        const flat = { ...r };
        delete flat.row; // strip internal row index
        return flat;
    });

    const ws = _getOrderedSheet(exportData, template);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Results');
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = baseFilename.endsWith('.xlsx') ? baseFilename : `${baseFilename}_${dateStr}.xlsx`;
    XLSX.writeFile(wb, filename);
}

// ── Smart Download Handlers (called from HTML onclick) ───────────────────────
window.handleSmartDownload = function (mode) {
    toggleDownloadMenu(false); // close menu first
    if (activeResultsFilter) {
        activeResultsFilter.download(mode);
    } else {
        // Fallback: download everything if filter not initialized
        _doXlsxDownload(executionResults, `Results_${selectedDataType}`);
    }
};

window.toggleDownloadMenu = function (forceState) {
    // No-op: select dropdown handles opening/closing natively
};

// =============================================
// SHARED EXECUTION UTILITIES
// =============================================

// Execution state
let executionStartTime = null;
let executionTimerInterval = null;

// Format duration in human-readable format
function formatDuration(ms) {
    if (ms < 1000) return `${ms}ms`;
    const totalSeconds = ms / 1000;

    if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;

    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);

    if (hours > 0) {
        return `${hours}h ${minutes}m ${seconds}s`;
    } else {
        return `${minutes}m ${seconds}s`;
    }
}

// Start execution - initializes UI and timer
// =============================================
// SCREEN WAKE LOCK
// ---------------------------------------------
// A run is driven by THIS page: each batch is dispatched only after the
// previous one answers. If the machine sleeps mid-run the loop stops, and a
// batch already sent to the server can create its data while its result is
// lost. So the screen is held awake for as long as a run is in progress, the
// way a video player does it.
//
// The browser releases the lock whenever the tab is hidden, so it is taken
// again when the tab comes back. Needs https or localhost; where the API is
// missing (older browsers, Safari before 16.4) everything else still works.
// =============================================

let screenWakeLock = null;

async function acquireScreenWakeLock() {
    if (!('wakeLock' in navigator)) {
        console.log('[WakeLock] Not supported by this browser - the screen may sleep during a run.');
        updateWakeLockBadge(false);
        return;
    }
    try {
        screenWakeLock = await navigator.wakeLock.request('screen');
        screenWakeLock.addEventListener('release', () => {
            console.log('[WakeLock] Released by the browser.');
            screenWakeLock = null;
            updateWakeLockBadge(false);
        });
        console.log('[WakeLock] Screen held awake for this run.');
        updateWakeLockBadge(true);
    } catch (err) {
        // A denied or failed request must never stop a run.
        console.warn('[WakeLock] Could not hold the screen:', err && err.message);
        screenWakeLock = null;
        updateWakeLockBadge(false);
    }
}

function releaseScreenWakeLock() {
    if (screenWakeLock) {
        screenWakeLock.release().catch(() => {});
        screenWakeLock = null;
    }
    updateWakeLockBadge(false);
}

function updateWakeLockBadge(held) {
    const badge = document.getElementById('wake-lock-badge');
    if (!badge) return;
    badge.classList.toggle('hidden', !held);
}

// The lock is dropped when the tab is hidden; take it again on return, but
// only while a run is still going.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && window.isExecutionActive && !screenWakeLock) {
        acquireScreenWakeLock();
    }
});

function startExecution(buttonText = '⏳ Processing...') {
    executionStartTime = Date.now();
    window.isExecutionActive = true;

    // Hold the screen awake: a sleeping machine stops the batch loop mid-run.
    acquireScreenWakeLock();

    // Destroy any existing filter (new run wipes previous results)
    if (activeResultsFilter) {
        activeResultsFilter.destroy();
        activeResultsFilter = null;
    }
    // Close download menu if open
    toggleDownloadMenu(false);

    // Reset UI
    elements.executeBtn.disabled = true;
    elements.executeBtn.textContent = buttonText;
    elements.resultsSection.classList.remove('hidden');
    elements.downloadResultsBtn.classList.add('hidden');
    elements.resultsTbody.innerHTML = '';
    elements.progressText.textContent = '0 / 0';
    elements.progressBar.style.width = '0%';
    elements.passCount.textContent = '0';
    elements.failCount.textContent = '0';
    if (elements.partialCount) elements.partialCount.textContent = '0';
    if (elements.partialStat) elements.partialStat.classList.add('hidden');
    elements.executionTime.textContent = '0.0s';
    executionResults = [];
    lastRenderedIndex = 0; // Reset progressive rendering tracker

    // Start live timer update
    if (executionTimerInterval) clearInterval(executionTimerInterval);
    executionTimerInterval = setInterval(() => {
        const elapsed = Date.now() - executionStartTime;
        elements.executionTime.textContent = formatDuration(elapsed);
    }, 100);

    return { passCount: 0, failCount: 0 };
}

// Update progress during execution
function updateProgress(current, total, passCount, failCount, partialCount = 0) {
    elements.progressText.textContent = `${current} / ${total}`;
    elements.progressBar.style.width = `${(current / total) * 100}%`;
    elements.passCount.textContent = passCount;
    elements.failCount.textContent = failCount;
    // Only scripts that report 'Partial' show the badge; for every other
    // script it stays hidden and nothing about the summary changes.
    if (elements.partialCount) elements.partialCount.textContent = partialCount;
    if (elements.partialStat) elements.partialStat.classList.toggle('hidden', !partialCount);
}

// Complete execution - stops timer, shows download button, initializes filter
function completeExecution() {
    window.isExecutionActive = false;
    releaseScreenWakeLock();
    // Stop timer
    if (executionTimerInterval) {
        clearInterval(executionTimerInterval);
        executionTimerInterval = null;
    }

    // Final time update
    const totalTime = Date.now() - executionStartTime;
    elements.executionTime.textContent = formatDuration(totalTime);

    // Update button and show download
    elements.executeBtn.textContent = '✅ Completed';
    elements.downloadResultsBtn.classList.remove('hidden');

    // ── Initialize Results Filter ────────────────────────────────────────────
    const table = document.querySelector('#results-section .results-table');
    if (table && typeof ResultsFilter !== 'undefined' && executionResults.length > 0) {
        const template = TEMPLATES[selectedDataType];
        activeResultsFilter = new ResultsFilter({
            tableEl    : table,
            getData    : () => executionResults,
            isPassFn   : (row) => evaluateRowStatus(row, template).isPass,
            getFileName: () => `Results_${selectedDataType}`,
            onDownload : _doXlsxDownload,
            darkTheme  : false
        });
        activeResultsFilter.init();
        activeResultsFilter.sync();
    }
    // ─────────────────────────────────────────────────────────────────────────

    console.log(`Execution completed in ${formatDuration(totalTime)}`);

    // ---- AUDIT TRAIL HOOK ----
    // Fire-and-forget: record execution in audit trail (does not block UI)
    _recordAuditEntry(totalTime).catch(e => console.warn('[Audit] Recording failed (non-critical):', e));
}

/**
 * Collects execution metadata and sends it to the audit trail backend.
 * Called automatically at the end of every execution.
 * Sends input file (from upload) and output file (XLSX blob).
 */
async function _recordAuditEntry(totalTimeMs) {
    try {
        const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        const team = elements.dataNeededForSelect ? elements.dataNeededForSelect.value : '';
        const passCount = parseInt(elements.passCount?.textContent || '0', 10);
        // The audit record's failCount has always meant 'rows that did not fully
        // pass', and pass + fail has always been every row. 'Partial' rows are
        // counted in it for that reason, so the record keeps its old meaning for
        // every script and the backend needs no change.
        const partialCount = parseInt(elements.partialCount?.textContent || '0', 10);
        const failCount = parseInt(elements.failCount?.textContent || '0', 10) + partialCount;

        // --- Input File ---
        let inputFileName = null;
        let inputFileBase64 = null;
        const fileInput = elements.fileUpload;
        if (fileInput && fileInput.files && fileInput.files[0]) {
            const file = fileInput.files[0];
            inputFileName = file.name;
            inputFileBase64 = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = e => resolve(e.target.result.split(',')[1]); // strip data:...;base64,
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(file);
            });
        }

        // --- Output File (generate XLSX blob) ---
        let outputFileName = null;
        let outputFileBase64 = null;
        if (executionResults && executionResults.length > 0 && typeof XLSX !== 'undefined') {
            try {
                const exportData = executionResults.map(r => { const f = { ...r }; delete f.row; return f; });
                const ws = _getOrderedSheet(exportData, TEMPLATES[selectedDataType]);
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, 'Results');
                const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
                outputFileName = `Results_${selectedDataType}.xlsx`;
                outputFileBase64 = wbout;
            } catch (xlsErr) {
                console.warn('[Audit] Could not generate output file blob:', xlsErr);
            }
        }

        const payload = {
            isLocal,
            user: userName || 'Unknown',
            team,
            tenant: currentTenant || '—',
            loginUser: loginUser || '—',
            script: selectedDataType || '',
            dateTime: new Date(executionStartTime).toISOString(),
            executionTime: formatDuration(totalTimeMs),
            passCount,
            failCount,
            inputFileName,
            inputFileBase64,
            outputFileName,
            outputFileBase64,
            preReqChecked: isPreReqChecked,
            preReqReason: preReqFeedback
        };

        await fetch('/api/audit/record', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        console.log('[Audit] Execution recorded successfully.');
    } catch (e) {
        console.warn('[Audit] _recordAuditEntry error:', e);
    }
}

// Sleep utility
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// =============================================
// HISTORY TOGGLE LOGIC
// =============================================

let historyManager = null;

function initHistory() {
    const btn = document.getElementById('toggle-history-btn');
    const workbenchView = document.getElementById('workbench-view');
    const historyView = document.getElementById('history-view');
    const icon = document.getElementById('toggle-history-icon');
    const text = document.getElementById('toggle-history-text');

    if (!btn || !workbenchView || !historyView) return;

    btn.addEventListener('click', () => {
        const isShowingHistory = !historyView.classList.contains('hidden');

        if (isShowingHistory) {
            // Show Workbench
            historyView.classList.add('hidden');
            workbenchView.classList.remove('hidden');
            icon.textContent = '📜';
            text.textContent = 'Execution History';
        } else {
            // Show History
            workbenchView.classList.add('hidden');
            historyView.classList.remove('hidden');
            icon.textContent = '🏠';
            text.textContent = 'Back to Workbench';

            // Initialize or Refresh History
            if (!historyManager) {
                historyManager = new ExecutionHistoryManager('execution-history-root', {
                    userRole: userRoleType
                });
            } else {
                historyManager.userRole = userRoleType;
                historyManager._loadRecords().then(() => {
                    historyManager._applyFilters();
                    historyManager._renderTable();
                });
            }
        }
    });
}

// Initialize on load
document.addEventListener('DOMContentLoaded', initHistory);

// =============================================
// IMPORT CUSTOM SCRIPT HANDLING
// =============================================

// Check URL params for auto-open
const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get('openImport') === 'true' && elements.toggleImportLink) {
    elements.importScriptSection.classList.remove('hidden');
    elements.toggleImportLink.parentElement.classList.add('hidden');

    // Scroll to section
    setTimeout(() => {
        elements.importScriptSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 300); // Small delay to ensure render

    // Clean URL
    window.history.replaceState({}, document.title, window.location.pathname);
}

// Toggle Import Section
if (elements.toggleImportLink) {
    elements.toggleImportLink.addEventListener('click', (e) => {
        e.preventDefault();
        elements.importScriptSection.classList.remove('hidden');
        elements.toggleImportLink.parentElement.classList.add('hidden');
    });
}

// Cancel Import
if (elements.cancelImportBtn) {
    elements.cancelImportBtn.addEventListener('click', () => {
        elements.importScriptSection.classList.add('hidden');
        elements.toggleImportLink.parentElement.classList.remove('hidden');
        // Reset inputs
        elements.importScriptFile.value = '';
        elements.importScriptJson.value = '';
    });
}

// Confirm Import (Upload)
if (elements.confirmImportBtn) {
    elements.confirmImportBtn.addEventListener('click', async () => {
        const file = elements.importScriptFile.files[0];
        const jsonContent = elements.importScriptJson.value.trim();

        if (!file) {
            alert('Please select a Python script file (.py)');
            return;
        }

        if (!jsonContent) {
            alert('Please provide the UI Configuration JSON');
            return;
        }

        // Validate JSON
        try {
            JSON.parse(jsonContent);
        } catch (e) {
            alert('Invalid JSON format in UI Configuration');
            return;
        }

        // Prepare FormData
        const formData = new FormData();
        formData.append('script', file);
        formData.append('config', jsonContent);

        // UI Feedback
        const originalBtnText = elements.confirmImportBtn.textContent;
        elements.confirmImportBtn.disabled = true;
        elements.confirmImportBtn.textContent = 'Uploading...';

        try {
            const response = await fetch('/api/scripts/upload', {
                method: 'POST',
                body: formData
            });

            const result = await response.json();

            if (response.ok) {
                alert('Script uploaded and registered successfully!');

                // Hide section
                elements.importScriptSection.classList.add('hidden');
                elements.toggleImportLink.parentElement.classList.remove('hidden');

                // Reset inputs
                elements.importScriptFile.value = '';
                elements.importScriptJson.value = '';

                // Reload scripts list
                await loadCustomScripts();

            } else {
                throw new Error(result.error || 'Upload failed');
            }

        } catch (error) {
            console.error('Upload Error:', error);
            alert('Failed to upload script: ' + error.message);
        } finally {
            elements.confirmImportBtn.disabled = false;
            elements.confirmImportBtn.textContent = originalBtnText;
        }
    });
}
// --------------------------------------------------------------------------
// REFACTOR: Dynamic Template Generation
// --------------------------------------------------------------------------
// When a script is selected, we fetch its LIVE metadata to ensure Template is accurate.
async function syncTemplateWithLiveMeta(scriptName) {
    if (!scriptName) return;
    // Ensure .py extension is present
    if (!scriptName.endsWith('.py')) {
        scriptName += '.py';
    }
    try {
        console.log(`[Template Sync] Fetching live metadata for ${scriptName}...`);
        const res = await fetch(`/api/scripts/content?filename=${scriptName}`);
        if (!res.ok) throw new Error("Failed to fetch script content");

        const data = await res.json();
        const meta = data.meta;

        if (meta && (meta.columns || meta.inputColumns || meta.expected_columns)) {
            // Determine best source for columns
            // 1. meta.columns (Full object)
            // 2. meta.inputColumns (Alias)
            // 3. meta.expected_columns (String array -> mapping)

            let cols = meta.columns || meta.inputColumns;

            // If cols is just strings (e.g. expected_columns), convert to objects
            if (!cols && meta.expected_columns) {
                cols = meta.expected_columns.map(c => ({ name: c, type: 'Data', description: 'Auto-detected' }));
            }

            if (cols && cols.length > 0) {
                const currentTemplate = TEMPLATES[scriptName.replace('.py', '')] || TEMPLATES[scriptName];
                if (currentTemplate) {
                    console.log(`[Template Sync] Overriding registry columns with live metadata (${cols.length} cols).`);
                    // Map to template format: { header: 'Name', key: 'Name' }
                    currentTemplate.columns = cols.map(c => {
                        const colName = typeof c === 'string' ? c : (c.name || c.header || 'Unknown');
                        return {
                            header: colName,
                            key: colName,
                            required: typeof c === 'object' ? (c.type === 'Mandatory' || c.required === true) : false,
                            description: typeof c === 'object' ? (c.description || "") : ""
                        };
                    });

                    // Also sync other config if present
                    if (meta.batchSize) currentTemplate.batchSize = meta.batchSize;
                    if (meta.isMultithreaded !== undefined) currentTemplate.isMultithreaded = meta.isMultithreaded;
                    if (meta.groupByColumn) currentTemplate.groupByColumn = meta.groupByColumn;
                    if (meta.additionalAttributes) currentTemplate.additionalAttributes = meta.additionalAttributes;
                    if (meta.outputConfig) currentTemplate.outputConfig = meta.outputConfig;
                }
            }
        }
    } catch (e) {
        console.warn("[Template Sync] Failed to sync with live metadata", e);
    }
}

/**
 * Unified Status Evaluator
 * Checks custom pass criteria first, falls back to 'status' column default logic.
 */
function evaluateRowStatus(row, template) {
    const outConfig = (template && template.outputConfig) ? template.outputConfig : {};
    const passCriteria = outConfig.passCriteria || {};
    
    // 1. Check Custom Criteria
    if (passCriteria.column && row[passCriteria.column] !== undefined) {
        const val = String(row[passCriteria.column] || '').toLowerCase();
        if (passCriteria.values && passCriteria.values.length > 0) {
            const isPass = passCriteria.values.some(v => v.toLowerCase() === val);
            return { isPass, isFail: !isPass, isPartial: false, isStatusCol: true };
        } else {
            // Empty values list -> default logic on the specified column
            const isPass = (val === 'pass' || val === 'success' || val === 'true' || val === 'passed');
            const isPartial = (val === 'partial');
            return { isPass, isFail: !isPass && !isPartial, isPartial, isStatusCol: true };
        }
    }
    
    // 2. Default Fallback (Standard 'Status' column)
    // We look for 'status' or 'Status'
    const statusVal = String(row.status || row.Status || '').toLowerCase();
    const isPass = (statusVal === 'pass' || statusVal === 'success' || statusVal === 'true' || statusVal === 'passed');
    // 'Partial' is a third outcome: the row WAS created, but a step it asked for
    // did not run (a value was missing). It is not a failure - it is a row to
    // finish later - so it is counted and coloured on its own.
    // Scripts that never return 'Partial' are completely unaffected.
    const isPartial = (statusVal === 'partial');
    // For fails, we are a bit more specific to avoid marking 'Unknown' as Fail in the summary if we don't know
    const isFail = !isPartial && (statusVal.startsWith('fail') || statusVal.includes('error') || (statusVal !== '' && !isPass && statusVal !== 'unknown'));
    
    return { isPass, isFail, isPartial, isStatusCol: (row.status !== undefined || row.Status !== undefined) };
}
// --------------------------------------------------------------------------

// =============================================
// EXECUTE CUSTOM SCRIPT
// =============================================

// =============================================
// TEMPLATE ACTIONS
// =============================================

// Download Template
if (elements.exportBtn) {
    elements.exportBtn.addEventListener('click', () => {
        if (!selectedDataType) return alert('Please select a script first.');
        const template = TEMPLATES[selectedDataType];
        if (!template) return;

        // Create Excel Template
        let headers = template.columns.map(c => c.header);

        // Add Additional Attributes if enabled
        if (elements.enableAdditionalAttributes && elements.enableAdditionalAttributes.checked) {
            let extraAttrs = [];

            // 1. Prioritize Input Field (User Defined)
            if (elements.additionalAttributesInput && elements.additionalAttributesInput.value.trim()) {
                extraAttrs = elements.additionalAttributesInput.value.split(',').map(s => s.trim()).filter(s => s);
            }
            // 2. Fallback to Template Definition (Legacy)
            else if (template.additionalAttributes) {
                extraAttrs = template.additionalAttributes.map(attr => attr.name || attr);
            }

            if (extraAttrs.length > 0) {
                headers = [...headers, ...extraAttrs];
            }
        }

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet([], { header: headers });

        XLSX.utils.book_append_sheet(wb, ws, 'Template');
        XLSX.writeFile(wb, `${template.name}_Template.xlsx`);
    });
}

// Import Template (Trigger File Upload)
if (elements.importBtn) {
    elements.importBtn.textContent = 'Login and Import Template';
    elements.importBtn.addEventListener('click', () => {
        if (!selectedDataType) return alert('Please select a script first.');

        // Show Login/Upload Section Logic
        if (elements.loginSection) {
            elements.loginSection.classList.remove('hidden');
            elements.loginSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }

        if (elements.fileUpload) {
            // Auto-trigger removed as per user request
        }
    });
}


// =============================================
// LOGIN COMPONENT INITIALIZATION
// =============================================

document.addEventListener('DOMContentLoaded', () => {
    // 1. Clear Session on Reload (as per logic seen in v2) or keep?
    // User often wants fresh start or specific behavior.
    // Let's implement standard init.

    // Check if LoginComponent is defined (from global script)
    if (typeof LoginComponent !== 'undefined') {
        loginComponent = new LoginComponent('login-component-container', {
            apiEndpoint: '/api/user-aggregate/token', // Standard endpoint
            onLoginSuccess: (token, userDetails) => {
                authToken = token;
                currentEnvironment = userDetails.environment;
                currentTenant = userDetails.tenant;
                loginUser = userDetails.username;

                // Update Session UI
                if (elements.loginFormContainer) elements.loginFormContainer.classList.add('hidden');
                if (elements.sessionContainer) elements.sessionContainer.classList.remove('hidden');
                if (elements.uploadWorkflowContainer) {
                    elements.uploadWorkflowContainer.classList.remove('disabled-area');
                    elements.uploadWorkflowContainer.classList.remove('hidden'); // SHOW IT
                    elements.uploadWorkflowContainer.style.opacity = '1';
                    elements.uploadWorkflowContainer.style.pointerEvents = 'auto';
                }

                if (elements.sessionInfo) {
                    elements.sessionInfo.textContent = `${userDetails.username} (${userDetails.tenant}) [${userDetails.environment}]`;
                }

                // QA Data Setup (Master) needs no upload: enable Run right after login
                if (window.MasterFlow) window.MasterFlow.refresh();

                // If Environment selected, load refs
                // loadAssetReferenceData(); 
            },
            onLogout: () => {
                fullLogout();
            }
        });
    } else {
        console.error('LoginComponent class not found. Ensure login_component.js is loaded.');
    }

    // Additional Attributes Toggle
    if (elements.enableAdditionalAttributes) {
        elements.enableAdditionalAttributes.addEventListener('change', (e) => {
            if (elements.additionalAttributesInputContainer) {
                if (e.target.checked) {
                    elements.additionalAttributesInputContainer.classList.remove('hidden');
                } else {
                    elements.additionalAttributesInputContainer.classList.add('hidden');
                }
            }
        });
    }

    // Logout Hook

});


// =============================================
// EXECUTE SCRIPT LOGIC (RESTORED)
// =============================================

if (elements.executeBtn) {
    elements.executeBtn.addEventListener('click', async () => {
        if (!selectedDataType) return alert('Please select a script first.');
        const template = TEMPLATES[selectedDataType] || {};
        const noLoginRequired = template.requiresLogin === false;
        if (!authToken && !noLoginRequired) return alert('Please login first.');

        // QA Data Setup (Master): rows come from its form, not an uploaded file
        if (window.MasterFlow && window.MasterFlow.isMasterSelected()) return window.MasterFlow.execute();

        // 1. Get Rows from Data
        const fileInput = elements.fileUpload;
        if (!fileInput.files.length) return alert('Please upload a filled template or JSON file.');

        const file = fileInput.files[0];
        const isJson = file.name.toLowerCase().endsWith('.json') || file.name.toLowerCase().endsWith('.geojson');
        const reader = new FileReader();

        reader.onload = async (e) => {
            try {
                let rows = [];

                if (isJson) {
                    const jsonContent = JSON.parse(e.target.result);
                    // For direct JSON/GeoJSON, we treat the entire file as one dataset
                    rows = [{ "GeoJSON_Data": jsonContent }];
                } else {
                    const data = new Uint8Array(e.target.result);
                    const workbook = XLSX.read(data, { type: 'array' });
                    const firstSheetName = workbook.SheetNames[0];
                    const worksheet = workbook.Sheets[firstSheetName];
                    rows = XLSX.utils.sheet_to_json(worksheet);
                }

                if (rows.length === 0) return alert('File is empty.');

                // [START ROW LOGIC]
                let startFrom = parseInt(elements.startRowInput ? elements.startRowInput.value : 1);
                if (isNaN(startFrom) || startFrom < 1) startFrom = 1;

                // Adjust rows based on startFrom (Start Row is 1-indexed for user, so index 0 is row 1)
                const rowsToProcess = rows.slice(startFrom - 1);
                const totalToProcess = rowsToProcess.length;

                if (totalToProcess === 0) return alert('No rows to process starting from Row ' + startFrom);

                // 2. Start Execution
                const stats = startExecution();
                const total = rows.length; // Keep global total for progress reporting
                let processed = startFrom - 1;
                let pass = 0;
                let fail = 0;
                let partial = 0;

                // [PROCESSING OPTIONS LOGIC] - DRIVEN BY TEMPLATE
                const template = TEMPLATES[selectedDataType] || {};
                let batchSize = elements.batchSizeInput ? parseInt(elements.batchSizeInput.value) : parseInt(template.batchSize);
                if (isNaN(batchSize) || batchSize <= 0) batchSize = 1;
                
                const isParallel = template.isMultithreaded === true;

                console.log(`[Execute] Total Rows: ${total}, Start: ${startFrom}, BatchSize: ${batchSize}, Parallel: ${isParallel}`);

                executionResults = [];
                updateProgress(processed, total, 0, 0);

                // Get Env Config
                const envData = getEnvUrls(currentEnvironment);
                const apiBaseUrl = envData.apiBaseUrl;

                const config = {
                    environment: currentEnvironment,
                    tenant: currentTenant,
                    apiurl: apiBaseUrl, // Critical for scripts
                    apiBaseUrl: apiBaseUrl, // Also critical for converted scripts expecting this key
                    google_api_key: (typeof tagRefData !== 'undefined' && tagRefData.google_api_key) ? tagRefData.google_api_key : "",
                    boundary: {
                        minLat: elements.minLat ? elements.minLat.value : '',
                        maxLat: elements.maxLat ? elements.maxLat.value : '',
                        minLong: elements.minLong ? elements.minLong.value : '',
                        maxLong: elements.maxLong ? elements.maxLong.value : '',
                        locationName: elements.locationName ? elements.locationName.value : ''
                    },
                    targetLocation: (elements.v2LocationName && elements.v2LocationName.value) ? elements.v2LocationName.value : (document.getElementById('target-location-input') ? document.getElementById('target-location-input').value : ""),
                    area_size: (elements.v2AreaSize && !elements.v2SpecificConfig.classList.contains('hidden')) ? elements.v2AreaSize.value : undefined,
                    area_unit: (elements.v2AreaUnit && !elements.v2SpecificConfig.classList.contains('hidden')) ? elements.v2AreaUnit.value : undefined,
                    allowAdditionalAttributes: elements.enableAdditionalAttributes ? elements.enableAdditionalAttributes.checked : false,
                    additionalAttributes: (elements.enableAdditionalAttributes && elements.enableAdditionalAttributes.checked)
                        ? (elements.additionalAttributesInput && elements.additionalAttributesInput.value ? elements.additionalAttributesInput.value.split(',').map(s => s.trim()).filter(k => k) : [])
                        : [],
                    batchSize: batchSize
                };

                // Steps the user ticked (only for scripts declaring "optionalSteps");
                // an unticked step is reported as Skipped and its columns are not required.
                const stepsForRun = optionalStepsForRun(template);
                if (stepsForRun) config.optionalSteps = stepsForRun;

                try {
                    // Script groups run the file of the tenant picked above; every
                    // other script keeps its single registry filename.
                    const scriptFilename = tenantScriptFilename() || template.filename || selectedDataType;

                    // [V2 ROUTING]
                    const LEGACY_SCRIPTS = ['Area_Audit', 'Area Audit', 'Area_Audit.py'];
                    const isLegacy = LEGACY_SCRIPTS.some(n => selectedDataType.includes(n)) || (template.isLegacy);
                    const useV2 = !isLegacy && typeof ScriptExecutorV2 !== 'undefined';

                    if (useV2) {
                        // [V2 UPDATE] Additional Attributes Logic
                        if (elements.additionalAttributesInput && elements.additionalAttributesInput.value.trim()) {
                            const keysToManage = elements.additionalAttributesInput.value.split(',').map(s => s.trim()).filter(k => k);
                            const isEnabled = elements.enableAdditionalAttributes && elements.enableAdditionalAttributes.checked;

                            if (!isEnabled) {
                                console.log("[Execute] Stripping Additional Attributes (Disabled):", keysToManage);
                                rows.forEach(row => {
                                    keysToManage.forEach(k => {
                                        delete row[k];
                                    });
                                });
                            } else {
                                console.log("[Execute] Allowing Additional Attributes (Enabled):", keysToManage);
                            }
                        }
                    }

                    // [GROUPING & BATCHING LOGIC]
                    // 1. Pre-process rows into "Execution Units".
                    //    - If Grouping: One Unit = Array of rows belonging to one key.
                    //    - If No Grouping: One Unit = Single Row.

                    let executionUnits = [];
                    const groupByCol = template.groupByColumn;

                    if (groupByCol && groupByCol.trim()) {
                        console.log(`[Execute] Grouping by column: '${groupByCol}'`);

                        // "groupByFillDown": a row with an EMPTY key belongs to the row
                        // above it (e.g. a second asset for the same farmer, with the
                        // farmer columns left blank). Without this, those rows all
                        // collapse into one 'UNK' group and get split away from the row
                        // they belong to. Opt-in: a script without the key keeps the old
                        // behaviour exactly.
                        const fillDown = template.groupByFillDown === true;
                        let lastKey = null;

                        // Group rows efficiently
                        const groups = new Map();
                        rowsToProcess.forEach(row => {
                            let key = row[groupByCol];
                            const blank = key === undefined || key === null || String(key).trim() === '';
                            if (fillDown) {
                                if (blank) key = lastKey;
                                else lastKey = key;
                            }
                            key = key || 'UNK';
                            if (!groups.has(key)) groups.set(key, []);
                            groups.get(key).push(row);
                        });

                        // Convert Map values to Units (Array of Arrays)
                        executionUnits = Array.from(groups.values());
                        console.log(`[Execute] Formed ${executionUnits.length} Groups from ${rowsToProcess.length} Rows.`);

                    } else {
                        // No grouping, each row is a unit
                        executionUnits = rowsToProcess;
                    }

                    // 2. Form Batches from Units
                    // We must NOT split a Unit across batches.
                    // However, if a single Unit is larger than batchSize, it must stand alone in a batch (or overflow).

                    const batches = [];
                    let currentBatch = [];
                    let currentBatchSize = 0;

                    for (const unit of executionUnits) {
                        const unitRows = Array.isArray(unit) ? unit : [unit];
                        const unitSize = unitRows.length;

                        // If adding this unit exceeds batchSize AND we already have data, push current batch
                        if (currentBatchSize + unitSize > batchSize && currentBatchSize > 0) {
                            batches.push(currentBatch);
                            currentBatch = [];
                            currentBatchSize = 0;
                        }

                        // Add unit to current batch
                        currentBatch = currentBatch.concat(unitRows);
                        currentBatchSize += unitSize;
                    }
                    if (currentBatch.length > 0) batches.push(currentBatch);

                    console.log(`[Execute] Prepared ${batches.length} Batches for execution.`);

                    // 3. Process Batches
                    if (isParallel) {
                        console.log(`[Execute] RUNNING IN PARALLEL MODE (Concurrency: 5)`);
                        
                        // Limit concurrency to 5 even in parallel mode to be gateway-friendly
                        const concurrencyLimit = 5;
                        for (let i = 0; i < batches.length; i += concurrencyLimit) {
                            const currentBatchSet = batches.slice(i, i + concurrencyLimit);
                            console.log(`[Execute] Parallel Set: ${i / concurrencyLimit + 1}`);
                            
                            const promises = currentBatchSet.map(async (chunk, index) => {
                                let chunkResults = [];
                                const executor = new ScriptExecutorV2({ apiBaseUrl: apiBaseUrl, debug: true });
                                chunkResults = await executor.execute(scriptFilename, chunk, authToken, config, config.boundary);
                                
                                // Accumulate Results
                                executionResults = executionResults.concat(chunkResults);
                                
                                // Update Stats
                                const template = TEMPLATES[selectedDataType];
                                const chunkStatuses = chunkResults.map(r => evaluateRowStatus(r, template));
                                const chunkPass = chunkStatuses.filter(s => s.isPass).length;
                                const chunkPartial = chunkStatuses.filter(s => s.isPartial).length;
                                const chunkFail = chunkResults.length - chunkPass - chunkPartial;
                                
                                pass += chunkPass;
                                fail += chunkFail;
                                partial += chunkPartial;
                                processed += chunk.length;
                                
                                updateProgress(processed, total, pass, fail, partial);
                                renderExecutionResults(); // Render immediately as each batch completes (real-time table update)
                                return chunkResults;
                            });
                            
                            await Promise.all(promises);
                            renderExecutionResults(); // Safety final render to ensure no results are missed
                            await new Promise(r => setTimeout(r, 100)); // Brief breath
                        }
                    } else {
                        // SEQUENTIAL MODE (Standard)
                        for (let i = 0; i < batches.length; i++) {
                            const chunk = batches[i];
                            console.log(`[Execute] Sequential Batch ${i + 1}/${batches.length} (${chunk.length} rows)`);

                            let chunkResults = [];
                            if (useV2) {
                                const executor = new ScriptExecutorV2({ apiBaseUrl: apiBaseUrl, debug: true });
                                chunkResults = await executor.execute(scriptFilename, chunk, authToken, config, config.boundary);
                            } else {
                                const response = await fetch('/api/scripts/execute', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        scriptName: scriptFilename,
                                        rows: chunk,
                                        token: authToken,
                                        envConfig: config
                                    })
                                });

                                if (!response.ok) {
                                    if (response.status === 401) {
                                        const err = new Error('Session Expired');
                                        err.status = 401;
                                        err.lastSuccessfulRow = processed;
                                        throw err;
                                    }
                                    const err = await response.json();
                                    chunkResults = chunk.map(r => ({ ...r, status: 'Error', response: err.error || 'Batch failed' }));
                                } else {
                                    chunkResults = await response.json();
                                }
                            }

                            executionResults = executionResults.concat(chunkResults);
                            const template = TEMPLATES[selectedDataType];
                            const chunkStatuses = chunkResults.map(r => evaluateRowStatus(r, template));
                            const chunkPass = chunkStatuses.filter(s => s.isPass).length;
                            const chunkPartial = chunkStatuses.filter(s => s.isPartial).length;
                            const chunkFail = chunkResults.length - chunkPass - chunkPartial;

                            pass += chunkPass;
                            fail += chunkFail;
                            partial += chunkPartial;
                            processed += chunk.length;

                            renderExecutionResults();
                            updateProgress(processed, total, pass, fail, partial);
                            await new Promise(r => setTimeout(r, 50));
                        }
                    }


                } catch (error) {
                    console.error('Execution Critical Failure:', error);
                    if (error.status === 401) {
                        const resumeRow = (error.lastSuccessfulRow || processed) + 1;
                        alert(`🛑 Session Expired\n\nExecution stopped at row ${processed}. \nPlease re-login and resume by setting "Start from Row" to ${resumeRow}.`);
                    } else {
                        alert('Execution Interrupted: ' + error.message);
                    }
                } finally {
                    completeExecution();
                }

            } catch (readErr) {
                console.error('File Read/Parse Error:', readErr);
                alert('Failed to read or parse the uploaded file. Please ensure it is valid.');
                completeExecution();
            }
        };

        if (isJson) {
            reader.readAsText(file);
        } else {
            reader.readAsArrayBuffer(file);
        }
    });
}

// =============================================
// AREA AUDIT V2 LOGIC
// =============================================
if (elements.v2ResolveBtn) {
    console.log("[Init] V2 Resolve Button Found");
    elements.v2ResolveBtn.addEventListener('click', async () => {
        console.log("[V2] Resolve Clicked");
        const locName = elements.v2LocationName.value.trim();
        if (!locName) return alert("Please enter a location name.");

        const btn = elements.v2ResolveBtn;
        const originalText = btn.innerText;
        btn.innerText = "⏳";
        btn.disabled = true;

        try {
            // Use Backend Proxy (Server-Side Geocoding)
            // This avoids loading the heavy Google Maps Client Library
            const response = await fetch('/api/geocode', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ address: locName })
            });

            const data = await response.json();

            btn.innerText = "📍 Resolve";
            btn.disabled = false;

            // Handle Proxy Response (Single Object with geometry) OR Raw Google Response (Array)
            const geometry = data.geometry || (data.results && data.results[0] ? data.results[0].geometry : null);

            if (geometry) {
                console.log("[V2] Geocode Success:", data);

                const bounds = geometry.bounds;
                const viewport = geometry.viewport;
                const finalBounds = bounds || viewport;

                if (finalBounds) {
                    // Google API returns { northeast: {lat, lng}, southwest: {lat, lng} }
                    const ne = finalBounds.northeast;
                    const sw = finalBounds.southwest;

                    elements.maxLat.value = ne.lat;
                    elements.maxLong.value = ne.lng;
                    elements.minLat.value = sw.lat;
                    elements.minLong.value = sw.lng;

                    if (elements.boundaryConfig) elements.boundaryConfig.classList.remove('hidden');
                } else {
                    alert("Location found, but no boundary bounds returned.");
                }
            } else {
                console.error("[V2] Geocode Failed:", data);
                // Try to extract error message from raw google error if passed through
                const errMsg = data.error_message || data.status || (data.error ? data.error : 'Unknown error');
                alert('Geocode failed: ' + errMsg);
            }

        } catch (e) {
            console.error("[V2] Error resolving boundary", e);
            alert("Error resolving boundary: " + e.message);
            btn.innerText = originalText;
            btn.disabled = false;
        }
    });
} else {
    console.warn("[Init] V2 Resolve Button NOT Found");
}

// =============================================
// CONSENT MODAL LOGIC
// =============================================
// Opens the consent dialog WHERE THE USER IS.
//
// The overlay is position:fixed, which centres it in the viewport - right on
// this page on its own. Embedded in Meta Console the iframe is as tall as its
// content and the OUTER page scrolls, so the iframe's "viewport" is the whole
// page: the dialog landed near the top and a user scrolled further down saw
// nothing but a dimmed page. When this document is not its own scroller, the
// dialog is instead placed against the button that opened it.
function showConsentModal(trigger) {
    const modal = elements.consentModal;
    if (!modal) return;

    const box = modal.querySelector('.consent-modal-box');
    const doc = document.documentElement;
    const scrollsItself = doc.scrollHeight > doc.clientHeight + 1;

    modal.classList.remove('anchored');
    modal.style.height = '';
    if (box) box.style.marginTop = '';

    if (!scrollsItself && trigger) {
        const rect = trigger.getBoundingClientRect();
        const top = Math.max(8, rect.top + window.scrollY - 40);
        modal.classList.add('anchored');
        modal.style.height = doc.scrollHeight + 'px';
        if (box) box.style.marginTop = top + 'px';
    }

    modal.classList.remove('hidden');

    // Harmless where the document cannot scroll; brings the dialog into view
    // where it can.
    if (box && box.scrollIntoView) {
        box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
}

function hideConsentModal() {
    if (!elements.consentModal) return;
    elements.consentModal.classList.add('hidden');
}

if (elements.consentBtn) {
    elements.consentBtn.addEventListener('click', () => {
        if (elements.consentModal) {
            if (elements.consentCheckbox) elements.consentCheckbox.checked = isPreReqChecked;
            if (elements.consentFeedback) elements.consentFeedback.value = preReqFeedback;
            validateConsentForm();
            showConsentModal(elements.consentBtn);
        }
    });
}

function validateConsentForm() {
    const isChecked = elements.consentCheckbox ? elements.consentCheckbox.checked : false;
    const feedbackVal = elements.consentFeedback ? elements.consentFeedback.value.trim() : '';
    if (elements.consentSaveBtn) {
        elements.consentSaveBtn.disabled = !(isChecked && feedbackVal.length > 0);
    }
}

if (elements.consentCheckbox) {
    elements.consentCheckbox.addEventListener('change', validateConsentForm);
}

if (elements.consentFeedback) {
    elements.consentFeedback.addEventListener('input', validateConsentForm);
}

if (elements.consentCancelBtn) {
    elements.consentCancelBtn.addEventListener('click', hideConsentModal);
}

if (elements.consentSaveBtn) {
    elements.consentSaveBtn.addEventListener('click', () => {
        isPreReqChecked = elements.consentCheckbox ? elements.consentCheckbox.checked : false;
        preReqFeedback = elements.consentFeedback ? elements.consentFeedback.value.trim() : '';
        
        if (elements.consentBtn) {
            elements.consentBtn.textContent = 'Consent Accepted ✅';
            elements.consentBtn.classList.add('accepted');
        }
        
        if (elements.executeBtn) {
            elements.executeBtn.disabled = false;
        }
        
        hideConsentModal();
    });
}




