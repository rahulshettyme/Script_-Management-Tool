"""
Internal regression test (not deployed). Run from project root:
    python "Internal Tests/python/test_generator_response_mapping.py"

Checks the prompt Manager/script_generator.py sends to the AI (the _call_ai transport seam is
patched in-process, so no provider is ever contacted):
  - the response-field precedence rules are present for generate and update
    (regression for "PR Batch Enable": a stale flat Expected Response made the AI read _id/srPlotId inside plotRisk)
  - pass criteria are passed to the AI only when configured
  - the prompt is otherwise unchanged (old prompt + appended rules), so nothing else about generation shifts
  - provider routing: the four UI providers each resolve to their own key/transport, and the
    generation credential is never sourced from Geocoding_api_key
  - a failed or incomplete generation raises instead of returning a runnable-looking stub
"""
import importlib.util
import io
import os
import unittest

NL = chr(10)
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
        self._orig = gen._call_ai

        def fake_call(prompt, provider=None):
            self.prompts.append(prompt)
            return True, 'def run(data, token, env_config):\n    return data\n', None
        gen._call_ai = fake_call

    def tearDown(self):
        gen._call_ai = self._orig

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


class ProviderKeySeparationTests(unittest.TestCase):
    """The generation key must never be sourced from the geocoding key.

    Geocoding_api_key is a RUNTIME key used inside generated scripts for Google
    location/area lookups. It is unrelated to script generation and a fallback
    to it would silently send the wrong credential to Anthropic.
    """

    def _with_env(self, **env):
        import os as _os
        saved = {k: _os.environ.get(k) for k in env}
        _os.environ.update({k: v for k, v in env.items() if v is not None})
        for k, v in env.items():
            if v is None:
                _os.environ.pop(k, None)
        return saved

    def test_generation_key_comes_from_anthropic_env_var(self):
        saved = self._with_env(ANTHROPIC_API_KEY='from-env')
        try:
            self.assertEqual(gen.get_anthropic_api_key(), 'from-env')
        finally:
            self._with_env(**saved)

    def test_generation_key_never_falls_back_to_geocoding_or_google(self):
        # Static check: a regression test must never move the real System/secrets.json,
        # so inspect only the lines that actually READ a key. Prose/comments are ignored.
        import inspect
        reads = [l for l in inspect.getsource(gen.get_anthropic_api_key).split(chr(10))
                 if '_get_key(' in l or 'os.environ.get(' in l or 'data.get(' in l]
        self.assertTrue(reads, 'could not locate the key reads')
        joined = chr(10).join(reads)
        for forbidden in ('Geocoding_api_key', 'google_api_key', 'gemini_api_key', 'GOOGLE_API_KEY',
                          'Google_Script_creation_API'):
            self.assertNotIn(forbidden, joined,
                             'Anthropic key must never read ' + forbidden)
        self.assertIn('ANTHROPIC_API_KEY', joined)
        self.assertIn('anthropic_api_key', joined)

    def test_no_generation_key_getter_reads_the_geocoding_key(self):
        # Geocoding_api_key is a RUNTIME key for generated scripts. No provider
        # credential may ever fall back to it, in either direction.
        import inspect
        for getter in (gen.get_anthropic_api_key, gen.get_gemini_api_key):
            reads = [l for l in inspect.getsource(getter).split(chr(10)) if '_get_key(' in l]
            self.assertTrue(reads, 'could not locate key reads in ' + getter.__name__)
            self.assertNotIn('Geocoding', chr(10).join(reads),
                             getter.__name__ + ' must never read the geocoding key')

    def test_gemini_slots_read_their_own_secrets_field(self):
        import inspect
        src = inspect.getsource(gen.get_gemini_api_key)
        self.assertIn('Google_Script_creation_API_1', src)
        self.assertIn('Google_Script_creation_API_2', src)
        saved = self._with_env(GOOGLE_API_KEY='slot-one', GOOGLE_API_KEY_2='slot-two')
        try:
            self.assertEqual(gen.get_gemini_api_key(1), 'slot-one')
            self.assertEqual(gen.get_gemini_api_key(2), 'slot-two')
        finally:
            self._with_env(**saved)

    def test_single_transport_seam_for_both_entry_points(self):
        src = io.open(gen.__file__, encoding='utf-8').read()
        self.assertEqual(gen.CLAUDE_MODEL, 'claude-opus-5-5')
        # The unbounded model-discovery loop that caused the 5-minute timeout is gone.
        self.assertFalse(hasattr(gen, '_call_gemini_with_candidates'))
        self.assertFalse(hasattr(gen, '_get_applicable_models'))
        # generate_script and update_script_with_ai must both go through the one seam.
        self.assertEqual(src.count('success, content, err = _call_ai(prompt)'), 2)

    def test_four_providers_route_to_their_own_transport(self):
        calls = []
        orig = (gen._call_gemini, gen._call_claude, gen._call_claude_cli,
                gen.get_gemini_api_key, gen.get_anthropic_api_key)
        gen._call_gemini = lambda key, prompt: calls.append(('gemini', key)) or (True, 'x', None)
        gen._call_claude = lambda key, prompt: calls.append(('claude_api', key)) or (True, 'x', None)
        gen._call_claude_cli = lambda prompt: calls.append(('claude_cli', None)) or (True, 'x', None)
        gen.get_gemini_api_key = lambda slot=1: 'gkey-%s' % slot
        gen.get_anthropic_api_key = lambda: 'akey'
        try:
            for provider in gen.PROVIDERS:
                gen._call_ai('p', provider=provider)
            with self.assertRaises(gen.GenerationError):
                gen._call_ai('p', provider='gpt-4')
        finally:
            (gen._call_gemini, gen._call_claude, gen._call_claude_cli,
             gen.get_gemini_api_key, gen.get_anthropic_api_key) = orig
        self.assertEqual(calls, [('gemini', 'gkey-1'), ('gemini', 'gkey-2'),
                                 ('claude_cli', None), ('claude_api', 'akey')])

    def test_claude_cli_never_inherits_an_api_key(self):
        # The CLI provider exists to use the subscription. ANTHROPIC_API_KEY in the
        # child environment would silently bill API credits instead.
        import inspect
        src = inspect.getsource(gen._call_claude_cli)
        self.assertIn('env.pop("ANTHROPIC_API_KEY", None)', src)
        self.assertIn('env.pop("ANTHROPIC_AUTH_TOKEN", None)', src)

    def test_provider_status_lists_every_provider(self):
        status = gen.provider_status()
        self.assertEqual(list(status['providers'].keys()), list(gen.PROVIDERS))
        self.assertIn(status['active'], gen.PROVIDERS)
        for pid, info in status['providers'].items():
            self.assertIn('ready', info)
            self.assertTrue(info.get('label'), pid + ' needs a UI label')

    def test_geofence_postprocessing_still_rewrites_to_geocoding_key(self):
        # Generated code that reaches for google_api_key in a geofence call must
        # still be rewritten to Geocoding_api_key.
        bad = NL.join([
            'import components.geofence_utils_v2 as geofence_utils',
            'def run(data, token, env_config):',
            "    geofence_utils.get_boundary(a, env_config.get('google_api_key'))",
        ]) + NL
        orig = gen._call_ai
        gen._call_ai = lambda prompt, provider=None: (True, bad, None)
        try:
            out = gen.generate_script('desc', False, ['CA ID'])
        finally:
            gen._call_ai = orig
        self.assertIn("env_config.get('Geocoding_api_key')", out)
        self.assertNotIn("env_config.get('google_api_key')", out)


class FailLoudTests(unittest.TestCase):
    """A failed generation must never return a runnable-looking placeholder.

    Regression for 2026-12-08: with no key (and later, with no API credits) the
    generator returned a heuristic stub wrapped in status "success". It reached
    the UI, looked like a real 15-line script and was nearly sent to
    Proceed-to-Test. Failures must surface as GenerationError.
    """

    def _no_keys(self):
        """Every provider unconfigured, so each one must fail loudly on its own message."""
        orig = (gen.get_anthropic_api_key, gen.get_gemini_api_key, gen._find_claude_cli)
        gen.get_anthropic_api_key = lambda: ''
        gen.get_gemini_api_key = lambda slot=1: ''
        gen._find_claude_cli = lambda: None
        return orig

    def _restore(self, orig):
        (gen.get_anthropic_api_key, gen.get_gemini_api_key, gen._find_claude_cli) = orig

    def test_no_key_raises_instead_of_returning_a_stub(self):
        expected = {
            'gemini_1': 'Google_Script_creation_API_1',
            'gemini_2': 'Google_Script_creation_API_2',
            'claude_api': 'ANTHROPIC_API_KEY',
            'claude_cli': 'claude',
        }
        orig = self._no_keys()
        orig_active = gen.get_active_provider
        try:
            for provider, needle in expected.items():
                gen.get_active_provider = (lambda p: (lambda: p))(provider)
                with self.assertRaises(gen.GenerationError, msg=provider) as cm:
                    gen.generate_script('desc', False, ['CA ID'])
                self.assertIn(needle, str(cm.exception))
        finally:
            gen.get_active_provider = orig_active
            self._restore(orig)

    def test_ai_failure_raises_instead_of_returning_a_stub(self):
        orig = gen._call_ai
        gen._call_ai = lambda prompt, provider=None: (False, None, 'credit balance is too low')
        try:
            with self.assertRaises(gen.GenerationError) as cm:
                gen.generate_script('desc', False, ['CA ID'])
            self.assertIn('credit balance', str(cm.exception))
        finally:
            gen._call_ai = orig

    def test_truncated_generation_raises_instead_of_reaching_the_ui(self):
        # Regression: a provider returned a 238-char fragment with no run() and it
        # was offered as a finished script. Anything without the runner contract fails.
        orig = gen._call_ai
        gen._call_ai = lambda prompt, provider=None: (True, 'import requests' + NL + '# ...' + NL, None)
        try:
            for entry in (lambda: gen.generate_script('desc', False, ['CA ID']),
                          lambda: gen.update_script_with_ai(
                              'def run(data, token, env_config):' + NL + '    return data' + NL,
                              'desc', False, ['CA ID'])):
                with self.assertRaises(gen.GenerationError) as cm:
                    entry()
                self.assertIn('incomplete script', str(cm.exception))
        finally:
            gen._call_ai = orig

    def test_update_failure_raises_instead_of_returning_original(self):
        orig = gen._call_ai
        gen._call_ai = lambda prompt, provider=None: (False, None, 'boom')
        try:
            with self.assertRaises(gen.GenerationError):
                gen.update_script_with_ai('def run(data, token, env_config):' + NL +
                                          '    return data' + NL, 'desc', False, ['CA ID'])
        finally:
            gen._call_ai = orig

    def test_no_failure_path_can_emit_a_runnable_stub(self):
        # Static guard: the stub builder must not be reachable from any failure
        # return in generate_script / update_script_with_ai.
        src = io.open(gen.__file__, encoding='utf-8').read()
        body = src.split('def generate_script(', 1)[1]
        self.assertNotIn('generate_heuristic_script', body,
                         'a failure path still falls back to the heuristic stub')


if __name__ == '__main__':
    unittest.main(verbosity=2)
