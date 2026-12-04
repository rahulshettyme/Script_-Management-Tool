// =============================================================================
// Translation operation — backend routes (Execution History only).
// All Cropin translation calls run in the browser (spec: no backend/proxy). This module only records
// each translation action in the SAME audit trail + file storage used by script executions.
//
//   POST /api/operations/translation/audit
//
// Records carry operation: "translation" (script-execution records have no `operation` field).
// =============================================================================

const ACTIONS = {
    cloud_download_template: { mode: 'Cloud', label: 'Download Translation Template' },
    cloud_upload_template: { mode: 'Cloud', label: 'Upload Corrected Translation' },
    meta_download_template: { mode: 'Meta', label: 'Download Template' },
    meta_download_english_strings: { mode: 'Meta', label: 'Download English Strings' },
    meta_upload_google_template: { mode: 'Meta', label: 'Upload Google Template' },
    meta_download_translated: { mode: 'Meta', label: 'Download to Review' },
    meta_upload_corrected: { mode: 'Meta', label: 'Upload Review Template' }
};

const TEAMS = ['cs_team', 'qa_team'];

/** Validate the request body. Returns an error string or null. */
function validate(body) {
    if (!body || typeof body !== 'object') return 'Missing body';
    const action = ACTIONS[body.action];
    if (!action) return 'Unknown action';
    if (body.loginType !== action.mode) return 'loginType does not match action';
    if (!TEAMS.includes(body.team)) return 'Invalid team';
    // Meta is admin-only (admin actions are recorded under qa_team).
    if (action.mode === 'Meta' && body.team !== 'qa_team') return 'Meta translation is admin only';
    return null;
}

/** Build the audit-trail record (same shape as script records + translation fields). */
function buildRecord(body, files) {
    const action = ACTIONS[body.action];
    const ok = !!body.success;
    return {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        operation: 'translation',
        user: body.user || 'Unknown',
        team: body.team,
        tenant: body.tenant || '—',
        loginUser: body.loginUser || '—',
        script: `Translation · ${action.mode} · ${action.label}`,
        dateTime: body.dateTime || new Date().toISOString(),
        executionTime: body.executionTime || '',
        passCount: ok ? 1 : 0,
        failCount: ok ? 0 : 1,
        inputFile: files.inputFile || null,
        outputFile: files.outputFile || null,
        originalInputFile: body.inputFileName || '',
        originalOutputFile: body.outputFileName || '',
        preReqChecked: false,
        preReqReason: '',
        translationAction: body.action,
        loginType: action.mode,
        environment: body.environment || '',
        translationId: body.translationId || '',
        errorMessage: ok ? '' : String(body.errorMessage || 'Failed').slice(0, 1000)
    };
}

/**
 * @param app   express app
 * @param audit { readAuditTrail, writeAuditTrail, saveAuditFile } from backend/api.js (shared storage)
 */
function registerTranslationRoutes(app, audit) {
    app.post('/api/operations/translation/audit', async (req, res) => {
        try {
            const body = req.body || {};
            const error = validate(body);
            if (error) return res.status(400).json({ error });

            const isLocal = !!body.isLocal;
            const inputFile = (body.inputFileName && body.inputFileBase64)
                ? await audit.saveAuditFile(body.team, 'input', body.inputFileName, body.inputFileBase64)
                : null;
            const outputFile = (body.outputFileName && body.outputFileBase64)
                ? await audit.saveAuditFile(body.team, 'output', body.outputFileName, body.outputFileBase64)
                : null;

            const record = buildRecord(body, { inputFile, outputFile });
            const trail = await audit.readAuditTrail(isLocal);
            trail.records.push(record);
            await audit.writeAuditTrail(isLocal, trail);

            console.log(`[Audit] Recorded translation by ${record.user}: ${record.script} (${record.passCount ? 'pass' : 'fail'})`);
            res.json({ success: true, id: record.id });
        } catch (e) {
            console.error('[Audit] POST /api/operations/translation/audit error:', e);
            res.status(500).json({ error: 'Failed to record translation audit entry' });
        }
    });
}

module.exports = { registerTranslationRoutes, validate, buildRecord, ACTIONS };
