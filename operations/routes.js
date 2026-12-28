// =============================================================================
// Operations — backend entry point.
// Every non-script-execution operation offered in the workbench "Operation" dropdown registers its
// routes here, under /api/operations/<operation>/... . Called once from backend/api.js.
// Rule: new operations live in operations/<name>/ and never change the script-execution path.
// =============================================================================
const { registerTranslationRoutes } = require('./translation/translation_routes');
const { registerActionFeedbackConfigRoutes } = require('./action_feedback_config/action_feedback_config_routes');

module.exports = function registerOperationRoutes(app, audit) {
    registerTranslationRoutes(app, audit);
    // Action and Feedback Configuration (admin only): its own routes, no shared state.
    registerActionFeedbackConfigRoutes(app);
};
