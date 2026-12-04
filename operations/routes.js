// =============================================================================
// Operations — backend entry point.
// Every non-script-execution operation offered in the workbench "Operation" dropdown registers its
// routes here, under /api/operations/<operation>/... . Called once from backend/api.js.
// Rule: new operations live in operations/<name>/ and never change the script-execution path.
// =============================================================================
const { registerTranslationRoutes } = require('./translation/translation_routes');

module.exports = function registerOperationRoutes(app, audit) {
    registerTranslationRoutes(app, audit);
};
