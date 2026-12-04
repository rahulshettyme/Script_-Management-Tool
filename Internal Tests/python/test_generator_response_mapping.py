"""
Internal regression test (not deployed). Run from project root:
    python "Internal Tests/python/test_generator_response_mapping.py"

Checks the prompt Manager/script_generator.py sends to the AI (Gemini call patched in-process, no network):
  - the response-field precedence rules are present for generate and update
    (regression for "PR Batch Enable": a stale flat Expected Response made the AI read _id/srPlotId inside plotRisk)
  - pass criteria are passed to the AI only when configured
  - the prompt is otherwise unchanged (old prompt + appended rules), so nothing else about generation shifts
"""
import importlib.util
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location('script_generator_under_test', os.path.join(ROOT, 'Manager', 'script_generator.py'))
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)

OUT_CONF = {
    'isDynamicUI': True,
    'uiMapping': [{'colName': 'Status', 'value': 'data.plotRisk.status', 'logic': 'data.plotRisk.status of PR_Status API'}],
    'excelMapping': [],
    'passCriteria': {'column': 'Status', 'values': ['IN_PROGRESS', 'QUEUED']},
}


class GeneratorPromptTests(unittest.TestCase):
    def setUp(self):
        self.prompts = []
        self._orig = (gen.get_gemini_api_key, gen._get_applicable_models, gen._call_gemini_with_candidates)
        gen.get_gemini_api_key = lambda: 'fake-key'
        gen._get_applicable_models = lambda key: ['fake-model']

        def fake_call(key, models, payload):
            self.prompts.append(payload['contents'][0]['parts'][0]['text'])
            return True, 'def run(data, token, env_config):\n    return data\n', None
        gen._call_gemini_with_candidates = fake_call

    def tearDown(self):
        gen.get_gemini_api_key, gen._get_applicable_models, gen._call_gemini_with_candidates = self._orig

    def test_generate_prompt_has_field_precedence_rules(self):
        gen.generate_script('Step 1 [API]: ...', False, ['CA ID'], output_config=OUT_CONF)
        p = self.prompts[-1]
        self.assertIn('CRITICAL RESPONSE FIELD RESOLUTION', p)
        self.assertIn('Expected Response is only an illustrative', p)
        self.assertIn("item.get('_id') or item.get('srPlotId') (top level of the item)", p)
        self.assertIn('NEVER apply one field', p)

    def test_prompt_has_step_flow_and_row_key_rules(self):
        # Regression: AI gated PR_Status on a misplaced sample / pass values, and crashed with KeyError 'Status'
        # because blank Excel cells are omitted from the row dict.
        for call in (lambda: gen.generate_script('desc', False, ['CA ID'], output_config=OUT_CONF),
                     lambda: gen.update_script_with_ai('def run(data, token, env_config):\n    return data\n', 'desc', False, ['CA ID'], output_config=OUT_CONF)):
            call()
            p = self.prompts[-1]
            self.assertIn('CRITICAL STEP FLOW', p)
            self.assertIn("NEVER infer the continue/skip condition from an 'Expected Response' sample or from the Pass Criteria", p)
            self.assertIn('Blank Excel cells are OMITTED', p)
            self.assertIn("NEVER `row['Col']`", p)
            self.assertIn('NEVER to decide which rows go to the next step', p)

    def test_update_prompt_has_field_precedence_rules(self):
        gen.update_script_with_ai('def run(data, token, env_config):\n    return data\n', 'desc', False, ['CA ID'], output_config=OUT_CONF)
        self.assertIn('CRITICAL RESPONSE FIELD RESOLUTION', self.prompts[-1])
        self.assertIn("PASS CRITERIA (UI result counting only): the UI counts a row as Pass when output key 'Status'", self.prompts[-1])

    def test_pass_criteria_only_when_configured(self):
        gen.generate_script('desc', False, ['CA ID'], output_config=OUT_CONF)
        self.assertIn("output key 'Status' equals one of: IN_PROGRESS, QUEUED", self.prompts[-1])
        no_pc = dict(OUT_CONF, passCriteria=None)
        gen.generate_script('desc', False, ['CA ID'], output_config=no_pc)
        self.assertNotIn('PASS CRITERIA', self.prompts[-1])
        gen.generate_script('desc', False, ['CA ID'], output_config=None)
        self.assertNotIn('PASS CRITERIA', self.prompts[-1])
        self.assertIn('CRITICAL RESPONSE FIELD RESOLUTION', self.prompts[-1])

    def test_rest_of_prompt_unchanged(self):
        # Removing the new block must leave exactly the prompt the tool built before this change.
        gen.generate_script('desc', False, ['CA ID'], output_config=OUT_CONF)
        with_rules = self.prompts[-1]
        orig_rules = gen._response_mapping_rules
        gen._response_mapping_rules = lambda oc=None: ''
        try:
            gen.generate_script('desc', False, ['CA ID'], output_config=OUT_CONF)
        finally:
            gen._response_mapping_rules = orig_rules
        self.assertEqual(with_rules.replace(orig_rules(OUT_CONF), '', 1), self.prompts[-1])

    def test_generated_script_header_unchanged(self):
        out = gen.generate_script('desc', False, ['CA ID', 'farmerId'], output_config=OUT_CONF)
        self.assertIn('# EXPECTED_INPUT_COLUMNS: CA ID, farmerId', out)
        self.assertIn('def run(data, token, env_config):', out)


if __name__ == '__main__':
    unittest.main(verbosity=2)
