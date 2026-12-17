
import sys
import json
import os
import requests
import re
import shutil
import subprocess

# Force IPv4 for outbound calls: on networks where IPv6 is unreachable, urllib3 tries every
# AAAA record (8 for Gemini) with the full timeout before IPv4, stalling each call for minutes.
try:
    import socket
    import urllib3.util.connection as _urllib3_connection
    _urllib3_connection.allowed_gai_family = lambda: socket.AF_INET
except Exception:
    pass

def sanitize_code(code: str) -> str:
    """Sanitizes sensitive information like JWT tokens from the code."""
    jwt_pattern = r'eyJ[a-zA-Z0-9\-_]+\.[a-zA-Z0-9\-_]+\.[a-zA-Z0-9\-_]+'
    sanitized = re.sub(jwt_pattern, '"<REDACTED_ACCESS_TOKEN>"', code)
    return sanitized

def generate_heuristic_script(description):
    """Fallback: Generates a Python script by parsing the structured description directly."""
    import textwrap
    import re
    
    desc_lines = description.splitlines()
    imports = ["import requests", "import json", "import thread_utils"]
    
    generated_steps = []
    
    def flush_api_step(v_name, meth, u, pay, instr):
        v_name = v_name.replace(' ', '_')
        url_var = f"{v_name}_url"
        code = f"""
            # API Step: {v_name}
            {url_var} = f"{{env_config.get('apiBaseUrl')}}{u}"
            payload = {{}} # Construct from: {pay}
            {v_name} = requests.{meth.lower()}({url_var}, json=payload, headers={{'Authorization': token}})
            row['{v_name}_status'] = {v_name}.status_code
        """
        return textwrap.dedent(code).strip()

    steps = re.split(r'Step \d+ \[', description)
    for step_block in steps:
        if not step_block.strip(): continue
        step_type = "API" if step_block.startswith("API") else "LOGIC"
        content = step_block
        if step_type == "API":
            v_name = (re.search(r'- Step/Variable Name: (.*)', content).group(1).strip() if re.search(r'- Step/Variable Name: (.*)', content) else "api_resp")
            meth = (re.search(r'- Call (\w+) (.*)', content).group(1).strip() if re.search(r'- Call (\w+) (.*)', content) else "POST")
            u = (re.search(r'- Call (\w+) (.*)', content).group(2).strip() if re.search(r'- Call (\w+) (.*)', content) else "/url")
            pay = (re.search(r'- Payload Example: (.*)', content).group(1).strip() if re.search(r'- Payload Example: (.*)', content) else "{}")
            instr = (re.search(r'- Instructions: (.*)', content).group(1).strip() if re.search(r'- Instructions: (.*)', content) else "")
            generated_steps.append(flush_api_step(v_name, meth, u, pay, instr))
        elif step_type == "LOGIC":
            logic_text = re.search(r'- Logic: (.*)', content, re.DOTALL).group(1).strip() if re.search(r'- Logic: (.*)', content, re.DOTALL) else "Logic..."
            generated_steps.append(f"# LOGIC: {logic_text.replace(chr(10), ' ')}")

    if not generated_steps:
        generated_steps.append("# No steps detected. Manual implementation required.")

    steps_code_indented = textwrap.indent("\n\n".join(generated_steps), '            ')

    return f"""import requests
import json
import thread_utils

def run(data, token, env_config):
    base_url = env_config.get('apiBaseUrl')
    def process_row(row):
        try:
{steps_code_indented}
        except Exception as e:
            row['Error'] = str(e)
        return row
    return thread_utils.run_in_parallel(process_func=process_row, items=data)
"""

def _get_ist_header(base_text):
    from datetime import datetime, timedelta
    ist_time = datetime.utcnow() + timedelta(hours=5, minutes=30)
    return f"# {base_text} - {ist_time.strftime('%Y-%m-%d %H:%M:%S IST')}"

def clean_ai_headers(script_content):
    lines = script_content.splitlines()
    cleaned_lines = []
    stripping = True
    for line in lines:
        s = line.strip()
        if stripping:
            if not s: continue
            sl = s.lower()
            if sl.startswith(("# ai generated", "# ai updated", "# ai generation failed", "# ai update failed", "# original code:", "EXPECTED_INPUT_COLUMNS")): continue
            if s.startswith(('import ', 'from ', 'def ', 'class ', '@', 'if ', 'try:', 'print(')): stripping = False
            else: continue
        
        # AGGRESSIVE CLEANUP: Remove detected legacy logging wrappers
        if "def _log_req" in s or "def _log_get" in s or "def _log_post" in s or "def _log_put" in s:
            continue
        if "[API_DEBUG]" in s and "print(" in s:
            continue
            
        cleaned_lines.append(line)
    return "\n".join(cleaned_lines)

class GenerationError(Exception):
    """Raised when a script could not be generated.

    The generator must NEVER fall back to a placeholder/heuristic script:
    a stub reaches the UI as status "success", looks like a real result and
    can be sent to Proceed-to-Test. Failing loudly is the required behaviour.
    __main__ turns this into {"status": "error", "message": ...} and the UI
    shows "Generation Failed: <message>" without touching the code box.
    """


# --------------------------------------------------------------------------
# AI PROVIDERS
#
# Four selectable providers. The active one is chosen in the UI and stored as
# 'ai_provider' in System/db.json; it is NOT a secret. Selection is manual on
# purpose - there is no silent auto-failover, so a switch is always a
# deliberate act you can see in the UI.
#
#   gemini_1    Gemini, 'Google_Script_creation_API_1'   (default)
#   gemini_2    Gemini, 'Google_Script_creation_API_2'   (manual fallback)
#   claude_cli  Claude Code CLI subprocess, subscription (3rd source)
#   claude_api  Anthropic API, 'anthropic_api_key'       (least used)
#
# The Google keys are named *_Script_creation_API_* to keep them visibly
# distinct from 'Geocoding_api_key', which is a RUNTIME key consumed inside
# generated scripts for Google location/area lookups and is never read here.
#
# Every provider returns the SAME (success, code_text, error) tuple, so the
# prompt builder, post-processing, header injection and GenerationError
# handling downstream are identical whichever one is active.
# --------------------------------------------------------------------------

PROVIDERS = ("gemini_1", "gemini_2", "claude_cli", "claude_api")
DEFAULT_PROVIDER = "gemini_1"

# Pinned on purpose. The original Gemini path discovered ~38 models and walked
# them 2 attempts x 90s with no overall deadline, which blew the backend's 300s
# cap whenever models stalled. One pinned model removes that entire class of
# failure. flash-lite answers a full 22k-char generation prompt in ~4s.
GEMINI_MODEL = "gemini-flash-lite-latest"
GEMINI_TIMEOUT = 90

CLAUDE_MODEL = "claude-opus-5-5"
CLAUDE_CLI_MODEL = "claude-opus-5-5"
CLAUDE_CLI_TIMEOUT = 240  # under the backend's 300s cap

# The API provider asks for exactly one field back, so the script never has to
# be recovered by string-splitting markdown fences.
_CODE_SCHEMA = {
    "type": "object",
    "properties": {
        "code": {
            "type": "string",
            "description": "The complete Python script, source only. No markdown fences, no commentary.",
        }
    },
    "required": ["code"],
    "additionalProperties": False,
}


def _read_system_json(filename):
    """Reads System/<filename>, returning {} when absent or unreadable."""
    try:
        base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        path = os.path.join(base_dir, "System", filename)
        if os.path.exists(path):
            with open(path, 'r', encoding='utf-8') as f:
                return json.load(f)
    except Exception:
        pass
    return {}


def get_active_provider():
    """Which provider the UI has selected. Env var wins, for one-off overrides."""
    p = os.environ.get("AI_PROVIDER", "").strip()
    if p in PROVIDERS:
        return p
    for filename in ("db.json", "secrets.json"):
        p = str(_read_system_json(filename).get("ai_provider", "")).strip()
        if p in PROVIDERS:
            return p
    return DEFAULT_PROVIDER


def _get_key(env_name, *json_names):
    """Env var first, then System/secrets.json, then System/db.json."""
    key = os.environ.get(env_name, "").strip()
    if key:
        return key
    for filename in ("secrets.json", "db.json"):
        data = _read_system_json(filename)
        for name in json_names:
            k = str(data.get(name, "") or "").strip()
            if k:
                return k
    return ""


def get_anthropic_api_key():
    """Key used to GENERATE scripts via the Anthropic API.

    Unrelated to Geocoding_api_key, which is a runtime key consumed INSIDE
    generated scripts for Google location/area lookups and is never read here.
    """
    return _get_key("ANTHROPIC_API_KEY", "anthropic_api_key", "claude_api_key")


def get_gemini_api_key(slot=1):
    """Gemini key for slot 1 or slot 2.

    Slot 1: Google_Script_creation_API_1 (legacy name google_api_key still read,
    so an older secrets.json keeps working). Slot 2: Google_Script_creation_API_2.

    Never reads Geocoding_api_key: that is a runtime key for generated scripts,
    not a script-generation credential.
    """
    if int(slot) == 2:
        return _get_key("GOOGLE_API_KEY_2",
                        "Google_Script_creation_API_2", "google_api_key_2", "gemini_api_key_2")
    return _get_key("GOOGLE_API_KEY",
                    "Google_Script_creation_API_1", "google_api_key", "gemini_api_key")


def _strip_code_fences(text):
    """Pulls the script out of a markdown-fenced reply, if one is used."""
    text = (text or "").strip()
    if "```python" in text:
        text = text.split("```python")[1].split("```")[0]
    elif text.startswith("```"):
        parts = text.split("```")
        if len(parts) > 1:
            text = parts[1]
            if text.lstrip().lower().startswith("python"):
                text = text.lstrip()[6:]
    return text.strip()


def _call_gemini(api_key, prompt, model=None):
    """Single pinned-model Gemini call. No model discovery, no fallback walk."""
    model = model or GEMINI_MODEL
    url = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent?key=%s" % (model, api_key)
    try:
        resp = requests.post(url, json={"contents": [{"parts": [{"text": prompt}]}]},
                             timeout=GEMINI_TIMEOUT)
    except requests.exceptions.Timeout:
        return False, None, "Gemini request timed out after %ss (model %s). Please retry." % (GEMINI_TIMEOUT, model)
    except Exception as e:
        return False, None, "Could not reach the Gemini API: %s" % e

    if resp.status_code != 200:
        detail = ""
        try:
            err = resp.json().get("error", {})
            detail = err.get("message", "") or ""
            if "limit: 0" in detail:
                detail = ("this model is not available on the key's billing tier "
                          "(free-tier limit is 0). " + detail)
        except Exception:
            detail = resp.text[:200]
        return False, None, "Gemini API error %s (model %s): %s" % (resp.status_code, model, detail[:400])

    try:
        data = resp.json()
        cand = (data.get("candidates") or [])
        if not cand:
            blocked = (data.get("promptFeedback") or {}).get("blockReason")
            return False, None, ("Gemini returned no candidates%s."
                                 % (" (blocked: %s)" % blocked if blocked else ""))
        reason = cand[0].get("finishReason")
        if reason and reason not in ("STOP", "MAX_TOKENS"):
            return False, None, "Gemini stopped early (finishReason=%s)." % reason
        text = cand[0]["content"]["parts"][0]["text"]
    except Exception as e:
        return False, None, "Could not read the Gemini response: %s" % e

    code = _strip_code_fences(text)
    if not code:
        return False, None, "Gemini returned an empty script."
    return True, code, None


def _find_claude_cli():
    """Locates the Claude Code CLI: explicit setting, PATH, then the VS Code extension."""
    configured = (os.environ.get("CLAUDE_CLI_PATH", "").strip()
                  or str(_read_system_json("secrets.json").get("claude_cli_path", "") or "").strip()
                  or str(_read_system_json("db.json").get("claude_cli_path", "") or "").strip())
    if configured and os.path.exists(configured):
        return configured

    found = shutil.which("claude")
    if found:
        return found

    # The VS Code extension bundles its own binary; pick the newest version.
    try:
        ext_root = os.path.join(os.path.expanduser("~"), ".vscode", "extensions")
        cands = []
        if os.path.isdir(ext_root):
            for name in os.listdir(ext_root):
                if name.startswith("anthropic.claude-code-"):
                    exe = os.path.join(ext_root, name, "resources", "native-binary", "claude.exe")
                    if not os.path.exists(exe):
                        exe = os.path.join(ext_root, name, "resources", "native-binary", "claude")
                    if os.path.exists(exe):
                        cands.append((name, exe))
        if cands:
            cands.sort()
            return cands[-1][1]
    except Exception:
        pass
    return ""


def _call_claude_cli(prompt):
    """Runs the Claude Code CLI headless (`claude -p`) on the subscription login.

    ANTHROPIC_API_KEY is stripped from the child environment on purpose: the CLI
    prefers it when present, which would bill API credits instead of using the
    subscription - the opposite of why this provider exists.
    """
    exe = _find_claude_cli()
    if not exe:
        return False, None, ("Claude Code CLI not found. Install it, or set 'claude_cli_path' "
                             "in System/secrets.json to the full path of claude.exe.")

    env = dict(os.environ)
    env.pop("ANTHROPIC_API_KEY", None)
    env.pop("ANTHROPIC_AUTH_TOKEN", None)
    env["PYTHONIOENCODING"] = "utf-8"

    cmd = [exe, "-p", prompt, "--output-format", "json",
           "--model", CLAUDE_CLI_MODEL, "--max-turns", "1"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=CLAUDE_CLI_TIMEOUT, env=env)
    except subprocess.TimeoutExpired:
        return False, None, "Claude CLI timed out after %ss. Please retry." % CLAUDE_CLI_TIMEOUT
    except Exception as e:
        return False, None, "Could not run the Claude CLI: %s" % e

    if proc.returncode != 0:
        return False, None, "Claude CLI exited %s: %s" % (proc.returncode, (proc.stderr or "")[-300:])

    try:
        data = json.loads((proc.stdout or "").strip())
    except Exception:
        return False, None, "Claude CLI returned unreadable output: %s" % (proc.stdout or "")[:200]

    if data.get("is_error"):
        return False, None, "Claude CLI error: %s" % str(data.get("result") or data.get("subtype"))[:300]

    code = _strip_code_fences(data.get("result") or "")
    if not code:
        return False, None, "Claude CLI returned an empty script."
    return True, code, None


def _call_claude(api_key, prompt):
    """Anthropic API call. Structured output, so no fence-splitting is needed."""
    try:
        import anthropic
    except ImportError:
        return False, None, ("The 'anthropic' package is not installed. "
                             "Run: pip install -r requirements-dev.txt")

    try:
        # 2 attempts x 120s = 240s worst case, under the 300s cap the backend enforces.
        client = anthropic.Anthropic(api_key=api_key, timeout=120.0, max_retries=1)
        resp = client.messages.create(
            model=CLAUDE_MODEL,
            max_tokens=16000,
            output_config={"format": {"type": "json_schema", "schema": _CODE_SCHEMA}},
            messages=[{"role": "user", "content": prompt}],
        )

        if resp.stop_reason == "refusal":
            detail = getattr(resp.stop_details, "explanation", None) or "no explanation given"
            return False, None, "Claude declined to generate this script (%s)." % detail
        if resp.stop_reason == "max_tokens":
            return False, None, ("Script was longer than the output limit (max_tokens). "
                                 "Split the steps into a smaller script and retry.")

        text = next((b.text for b in resp.content if b.type == "text"), None)
        if not text:
            return False, None, "Claude returned no text content."

        code = (json.loads(text).get("code") or "").strip()
        if not code:
            return False, None, "Claude returned an empty script."
        return True, _strip_code_fences(code), None

    except anthropic.AuthenticationError:
        return False, None, "Anthropic API key is invalid or missing (set ANTHROPIC_API_KEY or System/secrets.json -> anthropic_api_key)."
    except anthropic.PermissionDeniedError:
        return False, None, "Anthropic API key lacks permission for this model."
    except anthropic.NotFoundError:
        return False, None, "Unknown model '%s'." % CLAUDE_MODEL
    except anthropic.RateLimitError:
        return False, None, "Anthropic rate limit hit after retries. Please retry in a moment."
    except anthropic.APIStatusError as e:
        return False, None, "Anthropic API error %s: %s" % (e.status_code, e.message)
    except anthropic.APITimeoutError:
        return False, None, "Claude request timed out. Please retry."
    except anthropic.APIConnectionError:
        return False, None, "Could not reach the Anthropic API. Check network connectivity."
    except json.JSONDecodeError:
        return False, None, "Claude returned malformed JSON."
    except Exception as e:
        return False, None, "Script generation failed: %s" % e


def _validate_generated_code(code, provider):
    """Rejects a reply that is not a runnable script for this tool.

    Models occasionally return a truncated or partial answer that still looks
    like code. Without this guard it reaches the UI as a success and can be
    sent to Proceed-to-Test. The run() signature is the runner's hard
    requirement (runner_bridge raises without it), so it is the right check.
    """
    if 'def run(data, token, env_config)' not in (code or ''):
        raise GenerationError(
            "%s returned an incomplete script (%d chars, no 'def run(data, token, env_config)'). "
            "This is usually a truncated reply - please retry, or switch provider in the UI."
            % (provider, len(code or '')))


def _call_ai(prompt, provider=None):
    """Routes the prompt to the provider selected in the UI.

    Returns (success, code_text, error). No automatic failover between
    providers: if Gemini-1 is out of quota you switch to Gemini-2 (or the CLI)
    in the UI, so what ran is always what the UI says ran.
    """
    provider = provider or get_active_provider()

    if provider in ("gemini_1", "gemini_2"):
        slot = 2 if provider == "gemini_2" else 1
        key = get_gemini_api_key(slot)
        if not key:
            field = "Google_Script_creation_API_2" if slot == 2 else "Google_Script_creation_API_1"
            raise GenerationError(
                "No Gemini key configured for %s. Add '%s' to System/secrets.json, "
                "or switch provider in the UI." % (provider, field))
        return _call_gemini(key, prompt)

    if provider == "claude_cli":
        return _call_claude_cli(prompt)

    if provider == "claude_api":
        key = get_anthropic_api_key()
        if not key:
            raise GenerationError(
                "No Anthropic API key configured. Set ANTHROPIC_API_KEY or add "
                "'anthropic_api_key' to System/secrets.json, or switch provider in the UI.")
        return _call_claude(key, prompt)

    raise GenerationError("Unknown AI provider '%s'. Expected one of: %s"
                          % (provider, ", ".join(PROVIDERS)))


def provider_status():
    """Per-provider readiness, for the UI dropdown and /api/config/check-keys."""
    return {
        "active": get_active_provider(),
        "providers": {
            "gemini_1":   {"ready": bool(get_gemini_api_key(1)), "label": "Gemini-1 (Google_Script_creation_API_1)",      "model": GEMINI_MODEL},
            "gemini_2":   {"ready": bool(get_gemini_api_key(2)), "label": "Gemini-2 (Google_Script_creation_API_2)",    "model": GEMINI_MODEL},
            "claude_cli": {"ready": bool(_find_claude_cli()),    "label": "Claude CLI (subscription)",      "model": CLAUDE_CLI_MODEL},
            "claude_api": {"ready": bool(get_anthropic_api_key()), "label": "Claude API (credits)",         "model": CLAUDE_MODEL},
        },
    }


def _response_mapping_rules(output_config=None):
    """Prompt rules for resolving API response field paths and pass criteria.
    Only affects NEW generations/updates; already-generated scripts are untouched."""
    rules = (
        "\n\nCRITICAL RESPONSE FIELD RESOLUTION (applies when description inputs disagree):"
        "\n- Precedence for the path of each output field: (1) Output Mapping value/logic for that field, "
        "(2) Step Instructions, (3) 'Expected Response' sample. The Expected Response is only an illustrative "
        "sample and may be outdated; if it conflicts with a mapped path, FOLLOW THE MAPPING / INSTRUCTIONS."
        "\n- Resolve EVERY output field INDEPENDENTLY from its own mapping. A prefix such as 'data.' means the "
        "response item itself. Example: 'data.plotRisk.status' -> (item.get('plotRisk') or {}).get('status'); "
        "'data._id or data.srPlotId' -> item.get('_id') or item.get('srPlotId') (top level of the item)."
        "\n- NEVER apply one field's nesting (e.g. a 'plotRisk' wrapper) to another field whose mapping does not "
        "mention it. Do NOT substitute a nested object for the whole item (e.g. `(item.get('plotRisk') or item)`) "
        "when reading fields mapped at the top level."
        "\n\nCRITICAL STEP FLOW (which rows continue to the next step):"
        "\n- Decide whether a row/batch proceeds to the next step EXACTLY as the Step Instructions say "
        "(e.g. 'go to next API if the status code is 200' -> check `response.ok` / the status code only)."
        "\n- NEVER infer the continue/skip condition from an 'Expected Response' sample or from the Pass Criteria, "
        "and never iterate over a response's keys assuming they are row IDs unless the Instructions say so."
        "\n\nCRITICAL ROW KEY ACCESS:"
        "\n- Blank Excel cells are OMITTED from the 'row' dict, so ANY column (input or output, e.g. 'Status', "
        "'API response') may be missing. ALWAYS read row values with `row.get('Col')`, NEVER `row['Col']` - "
        "this includes keys the script set itself on some rows only (e.g. `results[key].get('Status')`). "
        "Writing with `row['Col'] = value` is fine."
    )
    pc = (output_config or {}).get('passCriteria') if isinstance(output_config, dict) else None
    if isinstance(pc, dict) and pc.get('column') and pc.get('values'):
        vals = ', '.join(str(v) for v in pc.get('values') if str(v).strip())
        rules += (
            f"\n- PASS CRITERIA (UI result counting only): the UI counts a row as Pass when output key '{pc['column']}' "
            f"equals one of: {vals} (case-insensitive). Write the raw API value into that key exactly as received. "
            "Use this ONLY for the final result value / Pass-Fail log text - NEVER to decide which rows go to the next step."
        )
    return rules

def generate_script(description, is_multithreaded=True, input_columns=None, allow_additional_attributes=False, enable_geofencing=False, output_config=None, output_columns=None):

    import_ins = ["requests", "json"]
    if is_multithreaded: 
        import_ins.append("thread_utils")
        import_ins.append("builtins")  # Required for accessing token/env_config in multithreaded scripts
    if enable_geofencing: import_ins.append("components.geofence_utils as geofence_utils")
    if allow_additional_attributes: import_ins.append("components.attribute_utils as attribute_utils")
    
    # Check if description contains Master Search steps
    has_master_search = "[Master Search]" in description or "[MASTER SEARCH]" in description.upper()
    if has_master_search: import_ins.append("master_search")
    
    col_req = f"\n    CRITICAL - INPUT COLUMNS: {input_columns}" if input_columns else ""
    run_req = "In run() function: return thread_utils.run_in_parallel(process_func=process_row, items=data, token=token, env_config=env_config). CRITICAL: process_row must have signature 'def process_row(row)' - token and env_config are injected into builtins by thread_utils, access them as builtins.token and builtins.env_config inside process_row." if is_multithreaded else "execute sequentially by iterating data"

    prompt = f"You are a Python expert. Description: {description}. {col_req}. Requirements: def run(data, token, env_config), import {', '.join(import_ins)}. {run_req}."
    if allow_additional_attributes: prompt += "\nNOTE: 'Allow Additional Attributes' is ENABLED. The script executor will AUTOMATICALLY inject additional attributes into your API payloads. However, if the description explicitly instructs to manually extract, merge, or replace additional attributes (e.g. step-by-step logic), you MUST write the explicit merging logic inside the Python script's process_row. To do this, write native Python code to iterate over the keys in the excel 'row' dictionary, skip the standard input/output columns (e.g. input columns like 'Farmer Name', 'Farmer ID' or 'Asset Name', 'Asset ID', and outputs like 'Status', 'Response'), and copy/overwrite all other custom columns and their values directly into payload['data'] (cast values to string if necessary). ❌ DO NOT use 'attribute_utils.add_attributes_to_payload' or any other function from 'components.attribute_utils' for this manual merging, as it might return early if the runtime UI checkbox is disabled."
    if enable_geofencing: prompt += "\nCRITICAL REQUIREMENT: Dynamic Geofencing is ENABLED. You MUST import components.geofence_utils as geofence_utils and use 'geofence_utils.check_geofence(lat, lon, env_config.get('targetLocation'), env_config.get('Geocoding_api_key'), cache=geo_cache)' to validate coordinates. Do NOT use hardcoded polygons. Do NOT fallback to simplified logic. Trust that geofence_utils is available."
    
    # Date Handling Guideline
    prompt += "\n\nCRITICAL DATE HANDLING REQUIREMENT:\nIf any input column represents a Date (such as sowingDate, Date of Sowing, Date, etc.) or if the description specifies mapping a date from Excel, Excel might parse it as a numeric serial number (e.g. 46218 for 2026-07-15). You MUST generate a date helper function in the script to convert Excel serial dates and standard date strings to the target format (e.g. YYYY-MM-DDT00:00:00.000Z).\nTo prevent non-date columns (like percentage, age, IDs) from being incorrectly converted to dates:\n1. If a value is a float/integer, do NOT convert it to an Excel serial date unless the column header name (key) contains one of these date-related keywords: 'date', 'dos', 'dob', 'time', 'sowing', 'pruning', or 'harvest' (case-insensitive). For other numeric columns (like age, percentages, count), leave them as floats/integers.\n2. For string values, if they contain '-' or '/' or fit standard date/time patterns, parse and format them into the ISO target format.\n3. Implement this safeguard directly within the excel_to_iso_date helper function by accepting both the value and optional/required key name, e.g. `def excel_to_iso_date(val, col_name=None):` and testing if `col_name` implies it's a date before converting numeric serial numbers. Import 'datetime' and 'timedelta' from 'datetime' package to do this."
    
    # Python Quote Compatibility Guideline (PEP 701)
    prompt += "\n\nCRITICAL PYTHON COMPATIBILITY REQUIREMENT:\n- Python 3.10 Compatibility: Reusing the same quote character inside an f-string expression (e.g. f'error: {result[\\'message\\']}') is a SyntaxError in Python 3.11 and older. ALWAYS alternate quote characters (e.g. use double quotes for the outer f-string f\"error: {result[\\'message\\']}\", or use double quotes for the inner key f\'error: {result[\"message\"]}\') to prevent SyntaxError: f-string: unmatched \'[\'. Apply this rule globally to all f-string statements, log prints, dictionary assignments, and error messages."
    
    # Add explicit import syntax requirements to prevent AI confusion
    prompt += "\n\nCRITICAL IMPORT SYNTAX - Use EXACTLY these import statements:"
    prompt += "\nimport requests"
    prompt += "\nimport json"
    if is_multithreaded:
        prompt += "\nimport thread_utils  # Direct import, NOT 'from components import thread_utils'"
        prompt += "\nimport builtins  # Required for accessing token/env_config"
    if enable_geofencing:
        prompt += "\nimport components.geofence_utils_v2 as geofence_utils  # CRITICAL: Use V2, NOT V1"
        prompt += "\n# FORBIDDEN: Do NOT use 'import components.geofence_utils' - MUST use geofence_utils_v2"
    if has_master_search:
        prompt += "\nimport components.master_search as master_search  # NOT 'from components import master_search'"
    
    if is_multithreaded:
        prompt += "\n\nCRITICAL THREAD SAFETY: If you use module-level caches (e.g., _geocode_cache = {}), YOU MUST USE A LOCK for thread-safe access to PREVENT data corruption and runtime errors. Use 'thread_utils.create_lock()' at the module level to create a lock. Example: `_lock = thread_utils.create_lock()`. Then pulse 'with _lock:' whenever you read/write to the cache dict inside process_row."
    
    prompt += "\n\nCRITICAL OUTPUT REQUIREMENT: The script logic MUST populate the output 'row' dictionary with the correct keys."
    if output_config and output_config.get('isDynamicUI'):
        ui_mapping = output_config.get('uiMapping', [])
        prompt += "\nFor the UI Progress grid, ensure these keys exist exactly as specified:"
        for m in ui_mapping:
             prompt += f"\n- Key '{m['colName']}': {m['logic']} (Source Value: {m['value']})"
        prompt += "\nEnsure these keys exist in the 'row' dictionary returned by process_row. Do not output 'Name', 'Code', 'Response' unless explicitly asked."
        prompt += "\nCRITICAL: Do NOT create duplicate output keys with minor variations (e.g. 'Farmer ID' and 'FarmerID'). If 'Farmer ID' is required by the UI and mentioned in input columns, use ONLY that key. Do not add 'FarmerID' as a separate key."
    prompt += _response_mapping_rules(output_config)

    if output_columns:
        if isinstance(output_columns, str):
            out_cols_list = [c.strip() for c in output_columns.split(',') if c.strip()]
        else:
            out_cols_list = output_columns
        prompt += "\nFor the Excel Results Sheet, ensure these output keys are populated in the 'row' dictionary exactly as specified:"
        for col in out_cols_list:
            prompt += f"\n- Key '{col}': Populated when the description instructs to write/record to this column name."

    prompt += """\n\nCRITICAL LOGGING REQUIREMENTS:
1. SUPPORT APIs (User lookup, Geofence, Master data) - MUST ALWAYS LOG:
   - ALWAYS add minimal logging for these APIs
   - Format: print(f"[LOOKUP_TYPE] {input} → Result: {output_summary}")
   - Example: print(f"[USER_LOOKUP] {user_name} → ID: {user_id or 'Not Found'}")
   - Example: print(f"[GEOFENCE] {location} → lat={lat:.6f}, lng={lng:.6f}")
   - DO NOT print full API request/response bodies, just the summary
   - These logs are CRITICAL for debugging - do not skip them

2. MAIN/FINAL API call (the primary purpose of the script, e.g., Create Farmer):
   - DO NOT add manual [API_DEBUG] print statements
   - The automatic wrapper will handle detailed logging for the main API

3. GENERAL:
   - Keep log output concise but informative
   - Always log the outcome of lookups (found/not found)
   - Always log coordinates from geofence calls
   - Python 3.10 Compatibility: Reusing the same quote character inside an f-string expression (e.g. f'Farmer not found: {result['message']}') is a SyntaxError in Python 3.10. ALWAYS alternate quote characters (e.g. use double quotes inside single-quoted f-strings: f'Farmer not found: {result["message"]}', or use triple quotes/regular formatting).

2. CRITICAL PAYLOAD HANDLING (Multipart/DTO vs JSON):
   - CHECK if the API Step URL or Description implies a Multipart/DTO upload (vs standard JSON).
   - Signals: "Payload Type: DTO_FILE", "Multipart", "upload", "file".
   - IF MULTIPART/DTO:
     - ❌ DO NOT use `json=payload` or `data=json.dumps(payload)`.
     - ❌ DO NOT set `Content-Type: application/json` header manually.
     - ✅ USE `files` parameter.
     - Code Pattern:
       ```python
       payload_data = { ... } # Construct your dictionary as usual
       # Wrap in Multipart 'dto' part
       files = {
           'dto': (None, json.dumps(payload_data), 'application/json')
       }
       # Execute
       response = requests.post(url, headers={'Authorization': f'Bearer {builtins.token}'}, files=files)
       ```
   - IF STANDARD JSON:
     - Use `requests.post(url, json=payload, ...)`

3. CRITICAL SUCCESS CONDITION:
   - APIs may return 200 (OK) or 201 (Created) for success.
   - ALWAYS check `if response.ok:` or `if response.status_code in [200, 201]:`.
   - ❌ DO NOT check `if response.status_code == 200:` (This causes false failures for 201).

4. CRITICAL DATA VALIDATION - PHONE NUMBERS:
   - If the input description mentions 'Phone Number' or 'Mobile Number', YOU MUST ENFORCE STRICT FORMATTING.
   - The allowed format is exact: "91 9876543210" or "91-9876543210" (Country Code [space/hyphen] Mobile Number).
   - Validation Logic (Python):
     ```python
     phone_raw = str(row.get('Phone Number', '')).strip()
     if ' ' in phone_raw:
         parts = phone_raw.split(' ')
     elif '-' in phone_raw:
         parts = phone_raw.split('-')
     else:
         row['Status'] = 'Fail'
         # CRITICAL: Use this EXACT error message format
         row['Response'] = 'Invalid phone number format. Required in 91 9876543210' 
         return row

     if len(parts) != 2:
         row['Status'] = 'Fail'
         row['Response'] = 'Invalid phone number format. Required in 91 9876543210'
         return row

     country_code = "+" + parts[0]
     mobile_number = parts[1]
     ```
   - Use `country_code` and `mobile_number` in your API payload.
   - Do NOT default to +91 if the format is wrong. FAIL THE ROW."""
    
    prompt += """

2. CRITICAL PAYLOAD HANDLING (Multipart/DTO vs JSON):
   - CHECK if the API Step URL or Description implies a Multipart/DTO upload (vs standard JSON).
   - Signals: "Payload Type: DTO_FILE", "Multipart", "upload", "file".
   - IF MULTIPART/DTO:
     - ❌ STRICTLY FORBIDDEN: DO NOT use `json=payload` or `data=json.dumps(payload)`.
     - ❌ STRICTLY FORBIDDEN: DO NOT set `Content-Type: application/json` header manually.
     - ✅ MUST USE `files` parameter.
     - Code Pattern:
       ```python
       payload_data = { ... } # Construct dictionary
       # Wrap in Multipart 'dto' - CRITICAL STRUCTURE
       files = {
           'dto': (None, json.dumps(payload_data), 'application/json')
       }
       # Execute
       response = requests.post(url, headers={'Authorization': f'Bearer {builtins.token}'}, files=files)
       ```
   - IF STANDARD JSON:
     - Use `requests.post(url, json=payload, ...)`

3. CRITICAL SUCCESS CONDITION:
   - APIs may return 200 (OK) or 201 (Created) for success.
   - ALWAYS check `if response.ok:` or `if response.status_code in [200, 201]:`.
   - ❌ DO NOT check `if response.status_code == 200:` (This causes false failures for 201).
   - Safe Nested Dictionary Access: When extracting nested fields from API responses (which might contain null/None values, e.g. `'auditedArea': null`), ALWAYS use `(response_dict.get('key') or {}).get('nested_key')` instead of `response_dict.get('key', {}).get('nested_key')`, to prevent AttributeError on NoneType objects."""
    
    prompt += """

CRITICAL URL HANDLING: When constructing API URLs using env_config apiBaseUrl, do NOT use `urljoin` with a path starting with `/`. It will destroy the path component (e.g. /qa7) of the base URL. Use f-strings like `f"{env_config.get('apiBaseUrl')}/my/api"` or ensure relative paths."""
    
    # Add thread_utils requirements if multithreaded
    if is_multithreaded:
        prompt += """\n\nCRITICAL THREAD_UTILS REQUIREMENTS:
1. FUNCTION SIGNATURE: process_row MUST have signature 'def process_row(row)' - it takes ONLY the row parameter.
2. ACCESSING TOKEN/ENV_CONFIG: thread_utils.run_in_parallel injects token and env_config into builtins.
   - Access them as: builtins.token and builtins.env_config
   - Example: base_url = builtins.env_config.get('apiBaseUrl')
   - Example: headers = {'Authorization': f'Bearer {builtins.token}'}
3. RUN FUNCTION: In run(data, token, env_config), call:
   return thread_utils.run_in_parallel(process_func=process_row, items=data, token=token, env_config=env_config)
4. DO NOT pass token/env_config as parameters to process_row - they are injected via builtins.
5. IMPORT: Add 'import builtins' at the top of the script to access builtins.token and builtins.env_config."""
    
    # ALWAYS add Master Search instructions - these are CRITICAL for any data lookup
    prompt += """\n\nCRITICAL MASTER SEARCH REQUIREMENTS:
🚨 FORBIDDEN: DO NOT write custom API calls for user, farmer, soiltype, irrigationtype, or any master data lookups.
You MUST use the master_search component for ALL master data lookups, UNLESS a step explicitly specifies to use a provided ID directly (e.g. "attribute 'assignedTo.id' using column 'AssignedTo User ID'") and there is no MASTER lookup step defined for that entity. In that case, map the column's value directly to the payload's ID field (e.g. `row.get('AssignedTo User ID')`) and do NOT call or import master_search. If a name field is also needed by the payload but not provided in the columns, use a placeholder name like `f"User_{assigned_to_user_id}"` or `None`.

1. IMPORT: Add 'import components.master_search as master_search' at the top

2. MASTER TYPES THAT REQUIRE master_search:
   - 'user' - User lookups (e.g., AssignedTo, Manager, CreatedBy)
   - 'farmer' - Farmer lookups
   - 'soiltype' - Soil type lookups
   - 'irrigationtype' - Irrigation type lookups
   - ANY other master data mentioned in db.json master_data_config

3. INITIALIZE CACHES (🚨 MODULE LEVEL ONLY - OUTSIDE ALL FUNCTIONS):
   - You MUST define these at the very top of your script, after imports.
   - For "search" mode masters (user, farmer): Create empty cache dict
     Example: _user_cache = {}
    - For "once" mode masters (soiltype, irrigationtype): Fetch all data
      CRITICAL: Use a consistent naming pattern: `_{master_type}_list`
      Example: _soiltype_list = master_search.fetch_all('soiltype', builtins.env_config)
      CRITICAL RETURN TYPE WARNING: master_search.fetch_all() returns a flat python list (e.g. `[item1, item2, ...]`). It is NOT a dictionary. DO NOT call `.get('items')` or `.get('data')` or access `['count']` on the returned list. If checking whether the fetch was successful/not empty, use `if not _soiltype_list:`.
    - 🚨 FORBIDDEN: DO NOT initialize these inside the `run()` or `process_row()` functions. They must be GLOBAL.

4. LOOKUP PATTERN (inside process_row function):
   6. MANDATORY LOGIC REPLACEMENT (SEARCH mode - ALL MASTER TYPES):
   🚨 CRITICAL: This optimization applies to ALL search-mode master types (user, farmer, project, etc.)
   
   For EACH search-mode master type in your script, you MUST apply this bypass pattern:
   
   **STEP 1: Detect ID Column at Module Level**
   At the start of run() function, check if the first row has the ID column.
   The column name pattern is typically: '{MasterTypeName}_id' or '{OutputFieldName}'
   
   Examples:
   - For 'user' master → Check for 'UserID' or 'AssignedTo_id' column
   - For 'farmer' master → Check for 'Farmer Name_id' or 'FarmerID' column
   - For 'project' master → Check for 'Project_id' or 'ProjectID' column
   
   **STEP 2: Apply Conditional Logic in process_row()**
   
   ```python
   # EXAMPLE 1: User Master Type
   # At start of run() function (MODULE LEVEL):
   _use_provided_user_ids = bool(data and data[0].get('UserID'))
   
   # Inside process_row(row):
   if _use_provided_user_ids:
       # STRICT MODE: Use provided ID, fail if missing.
       user_id = row.get('UserID')
       if not user_id:
           row['Status'] = 'Fail'
           row['Response'] = 'UserID is empty (Strict Mode)'
           print(f"[USER_LOOKUP] {assigned_to_name} → ID: Not Found (Empty in Strict Mode)")
           return row
       print(f"[USER_LOOKUP] {assigned_to_name} → ID: {user_id} (Provided)")
   else:
       # FALLBACK MODE: Perform Search
       result = master_search.search('user', assigned_to_name, builtins.env_config, _user_cache)
       if not result['found']:
           row['Status'] = 'Fail'
           row['Response'] = result['message']
           return row
       user_id = result['value']
   
   # EXAMPLE 2: Farmer Master Type
   # At start of run() function (MODULE LEVEL):
   _use_provided_farmer_ids = bool(data and data[0].get('Farmer Name_id'))
   
   # Inside process_row(row):
   if _use_provided_farmer_ids:
       # STRICT MODE: Use provided ID, fail if missing.
       farmer_id = row.get('Farmer Name_id')
       if not farmer_id:
           row['Status'] = 'Fail'
           row['Response'] = 'Farmer Name_id is empty (Strict Mode)'
           print(f"[FARMER_LOOKUP] {farmer_name} → ID: Not Found (Empty in Strict Mode)")
           return row
       print(f"[FARMER_LOOKUP] {farmer_name} → ID: {farmer_id} (Provided)")
   else:
       # FALLBACK MODE: Perform Search
       result = master_search.search('farmer', farmer_name, builtins.env_config, _farmer_cache)
       if not result['found']:
           row['Status'] = 'Fail'
           row['Response'] = result['message']
           return row
       farmer_id = result['value']
   ```
   
   🚨 CRITICAL RULES:
   - Apply this pattern to EVERY search-mode master in your script (user, farmer, project, etc.)
   - The bypass variable name should be: `_use_provided_{master_type}_ids`
   - ALWAYS add the print statement for logging whether ID was provided or searched
   - Initialize the bypass flag at the START of run() function, NOT inside process_row()
   
   For ONCE mode (soiltype, irrigationtype):
   CRITICAL RETURN TYPE WARNING: master_search.fetch_all() returns a flat python list (e.g. `[item1, item2, ...]`). It is NOT a dictionary. DO NOT call `.get('items')` or `.get('data')` or access `['count']` on the returned list. If checking whether the fetch was successful/not empty, use `if not _soiltype_list:` (do NOT check `.get('items')`).

   ```python
   # Use the exact variable name defined at module level (e.g. _soiltype_list)
   # _soiltype_list must be a list
   result = master_search.lookup_from_cache(_soiltype_list, 'name', row.get('SoilType'), 'id')
   if not result['found']:
       row['Status'] = 'Fail'
       row['Response'] = result['message']
       return row
   soil_type_id = result['value']
   ```

5. CRITICAL NOTES:
   - master_search handles ALL complexity: path variables, company_id injection, query parameters, caching
   - DO NOT construct /services/user/api/users or /services/authorization URLs manually
   - DO NOT use requests.get() for user/farmer lookups - use master_search.search()
   - The master_data_config in db.json defines all endpoints and parameters
   - search() returns: {'found': bool, 'value': extracted_value, 'message': str}

6. EXAMPLE - User Lookup:
   ❌ WRONG: `user_id = result['value']` (outside the 'if found' block)
   ✅ RIGHT: Ensure variables are only accessed if `result['found']` is True.
   
7. CRITICAL VARIABLE NAMING:
   - 🚨 🚨 DO NOT hallucinate variable names like `_soil_types_data` or `_irrigation_data`.
   - ALWAYS use the name YOU defined at the module level.
   - For "once" mode, the recommended pattern is `_{master_type}_list`.
"""
    
    # Add GEO Step instructions
    prompt += """\n\nCRITICAL GEO STEP REQUIREMENTS:
When the user specifies a GEO Step (address geocoding/geofencing), follow these EXACT steps:

1. IMPORT: Ensure 'import components.geofence_utils as geofence_utils' is at the top

2. FETCH GEOCODE DATA:
   ```python
   geocode_result = geofence_utils.get_boundary(address, builtins.env_config.get('Geocoding_api_key'))
   ```

3. TRANSFORM TO STANDARD FORMAT:
   ```python
   if geocode_result:
       address_component = geofence_utils.parse_address_component(geocode_result)
   ```

4. EXTRACT ONLY REQUIRED FIELDS:
   - parse_address_component() returns ALL available fields from Google API
   - The user's GEO Step will show an EXAMPLE output format
   - CRITICAL: Build your output dict using ONLY the fields shown in the user's example
   - Example: If user shows {"formattedAddress": "...", "country": "...", "latitude": ...}
     Then extract ONLY those fields from address_component:
     ```python
     output = {
         "formattedAddress": address_component.get("formattedAddress"),
         "country": address_component.get("country"),
         "latitude": address_component.get("latitude")
     }
     ```
   - DO NOT include fields the user didn't specify (e.g., if they don't show "bounds", don't include it)
   - Store this output dict as JSON string in the column name specified by user
   - Example: row['Address Component (non mandatory)'] = json.dumps(output)

5. AVAILABLE FIELDS in parse_address_component():
   - Basic: formattedAddress, placeId
   - Coordinates: latitude, longitude
   - Administrative: country, administrativeAreaLevel1-5
   - Locality: locality, sublocalityLevel1-5
   - Postal: postalCode, route, streetNumber
   - Geometry: bounds, viewport, locationType
   - Other: premise, subpremise, neighborhood, colloquialArea

6. CACHING (CRITICAL for performance):
   - Create a module-level cache: _geocode_cache = {}
   - Check cache before API call:
     ```python
     if address in _geocode_cache:
         address_component = _geocode_cache[address]
     else:
         geocode_result = geofence_utils.get_boundary(address, builtins.env_config.get('Geocoding_api_key'))
         address_component = geofence_utils.parse_address_component(geocode_result)
         _geocode_cache[address] = address_component
     ```

6. ERROR HANDLING:
   - If geocode_result is None, set appropriate error message in row['Response']
   - Always log the result: print(f"[GEOFENCE] {address} → lat={lat}, lng={lng}")

7. COLUMN PRESERVATION:
   - IMPORTANT: The `row` dictionary contains all columns from the input Excel.
   - You MUST return the original `row` dictionary with your modifications ('Status', 'Response', etc.)
   - DO NOT create a new dictionary for the return value, as this will drop "Additional Attributes" columns!

8. FORBIDDEN:
   - ❌ DO NOT try to parse address_components array manually
   - ❌ DO NOT use .get('address_components', {}).get('country') - this will fail!
   - ✅ ALWAYS use geofence_utils.parse_address_component() for transformation
"""
    success, content, err = _call_ai(prompt)
    
    # Post-processing: Fix API key name for geofence operations
    # The AI often ignores instructions and uses 'google_api_key' instead of 'Geocoding_api_key'
    # This ensures the correct API key is always used for geofence/geocoding operations
    # CRITICAL: Check if the generated code actually uses geofence_utils, not the enable_geofencing flag
    # (enable_geofencing is for runtime target location input, not for detecting component usage)
    if success and 'geofence_utils' in content:
        # Fix: geofence_utils.get_boundary calls should use Geocoding_api_key
        content = content.replace(
            "builtins.env_config.get('google_api_key')",
            "builtins.env_config.get('Geocoding_api_key')"
        )
        content = content.replace(
            'builtins.env_config.get("google_api_key")',
            'builtins.env_config.get("Geocoding_api_key")'
        )
        # Also fix direct env_config references (non-builtins)
        content = content.replace(
            "env_config.get('google_api_key')",
            "env_config.get('Geocoding_api_key')"
        )
        content = content.replace(
            'env_config.get("google_api_key")',
            'env_config.get("Geocoding_api_key")'
        )
    
    # Post-processing: Fix thread_utils parameter name
    # The AI sometimes uses 'process_row=' instead of 'process_func='
    if success and 'thread_utils.run_in_parallel' in content:
        content = content.replace(
            'thread_utils.run_in_parallel(process_row=',
            'thread_utils.run_in_parallel(process_func='
        )
    
    header = _get_ist_header('AI Generated')
    
    # [CONFIG INJECTION]
    header += f"\n# CONFIG: enableGeofencing = {str(enable_geofencing)}"
    header += f"\n# CONFIG: allowAdditionalAttributes = {str(allow_additional_attributes)}"

    if input_columns:
        col_str = ', '.join(input_columns) if isinstance(input_columns, list) else str(input_columns)
        header += f"\n# EXPECTED_INPUT_COLUMNS: {col_str}"
    
    if not success:
        raise GenerationError(err or "Script generation failed.")
    _validate_generated_code(content, get_active_provider())
    return f"{header}\n{content}"

def update_script_with_ai(existing_code, description, is_multithreaded=True, input_columns=None, allow_additional_attributes=False, enable_geofencing=False, output_config=None, output_columns=None):
    
    code = sanitize_code(clean_ai_headers(existing_code))
    
    prompt = f"Refactor this code to match the NEW description exactly.\n\nNEW DESCRIPTION:\n{description}\n\nEXISTING CODE:\n```python\n{code}\n```\n\nCRITICAL INSTRUCTIONS:\n1. The Description is the SOURCE OF TRUTH. Steps in the code that are NOT in the description MUST be REMOVED.\n2. Specifically, if an API call or logic block exists in the code but is not mentioned in the description, DELETE IT.\n3. Preserve helper functions, imports, and error handling.\n4. Update variable references as needed."
    prompt += "\n\nCRITICAL BEST PRACTICES:\n- Robust JSON Parsing: API responses might be a list `[...]` or a dict `{'data': [...]}`. Handle both cases. Example: `data = resp.json(); items = data if isinstance(data, list) else data.get('data', [])`\n- Robust String Matching: ALWAYS `.strip()` and `.lower()` when comparing strings (e.g. from Excel vs API) to avoid whitespace mismatches.\n- Error Handling: Do NOT use empty `except: pass`. Print error messages if setup steps fail.\n- URL Construction: Do NOT use `urljoin` if the second argument starts with `/` (e.g. `urljoin(base, '/api')`), as it modifies the base URL path. Reuse `base_url` directly with f-strings or strip leading slashes.\n- Environment Config: Use `env_config.get('apiBaseUrl')` as the primary key for the base URL.\n- Safe Nested Dictionary Access: When extracting nested fields from API responses (which might contain null/None values, e.g. `'auditedArea': null`), ALWAYS use `(response_dict.get('key') or {}).get('nested_key')` instead of `response_dict.get('key', {}).get('nested_key')`, to prevent AttributeError on NoneType objects.`"
    if allow_additional_attributes: prompt += "\nNOTE: 'Allow Additional Attributes' is ENABLED. The script executor handles this AUTOMATICALLY via payload interception. However, if the description explicitly instructs to manually extract, merge, or replace additional attributes (e.g. step-by-step logic), you MUST write the explicit merging logic inside the Python script's process_row. To do this, write native Python code to iterate over the keys in the excel 'row' dictionary, skip the standard input/output columns (e.g. input columns like 'Farmer Name', 'Farmer ID' or 'Asset Name', 'Asset ID', and outputs like 'Status', 'Response'), and copy/overwrite all other custom columns and their values directly into payload['data'] (cast values to string if necessary). ❌ DO NOT use 'attribute_utils.add_attributes_to_payload' or any other function from 'components.attribute_utils' for this manual merging, as it might return early if the runtime UI checkbox is disabled."
    if enable_geofencing: prompt += "\nCRITICAL UPDATE: Dynamic Geofencing is ENABLED. Replace any existing hardcoded polygon logic (e.g. INDIA_POLY) with 'geofence_utils.check_geofence(lat, lon, env_config.get('targetLocation'), env_config.get('Geocoding_api_key'), cache=geo_cache)'. Ensure 'geofence_utils_v2 as geofence_utils' is imported."
    
    # Date Handling Guideline
    prompt += "\n\nCRITICAL DATE HANDLING REQUIREMENT:\nIf any input column represents a Date (such as sowingDate, Date of Sowing, Date, etc.) or if the description specifies mapping a date from Excel, Excel might parse it as a numeric serial number (e.g. 46218 for 2026-07-15). You MUST generate a date helper function in the script to convert Excel serial dates and standard date strings to the target format (e.g. YYYY-MM-DDT00:00:00.000Z).\nTo prevent non-date columns (like percentage, age, IDs) from being incorrectly converted to dates:\n1. If a value is a float/integer, do NOT convert it to an Excel serial date unless the column header name (key) contains one of these date-related keywords: 'date', 'dos', 'dob', 'time', 'sowing', 'pruning', or 'harvest' (case-insensitive). For other numeric columns (like age, percentages, count), leave them as floats/integers.\n2. For string values, if they contain '-' or '/' or fit standard date/time patterns, parse and format them into the ISO target format.\n3. Implement this safeguard directly within the excel_to_iso_date helper function by accepting both the value and optional/required key name, e.g. `def excel_to_iso_date(val, col_name=None):` and testing if `col_name` implies it's a date before converting numeric serial numbers. Import 'datetime' and 'timedelta' from 'datetime' package to do this."
    
    # Python Quote Compatibility Guideline (PEP 701)
    prompt += "\n\nCRITICAL PYTHON COMPATIBILITY REQUIREMENT:\n- Python 3.10 Compatibility: Reusing the same quote character inside an f-string expression (e.g. f'error: {result[\\'message\\']}') is a SyntaxError in Python 3.11 and older. ALWAYS alternate quote characters (e.g. use double quotes for the outer f-string f\"error: {result[\\'message\\']}\", or use double quotes for the inner key f\'error: {result[\"message\"]}\') to prevent SyntaxError: f-string: unmatched \'[\'. Apply this rule globally to all f-string statements, log prints, dictionary assignments, and error messages."
    
    # Add explicit import syntax requirements
    has_master_search = "[Master Search]" in description or "[MASTER SEARCH]" in description.upper()
    prompt += "\n\nCRITICAL IMPORT SYNTAX - Use EXACTLY these import statements:"
    prompt += "\nimport requests"
    prompt += "\nimport json"
    if is_multithreaded:
        prompt += "\nimport thread_utils  # Direct import, NOT 'from components import thread_utils'"
        prompt += "\nimport builtins  # Required for accessing token/env_config"
    if enable_geofencing:
        prompt += "\nimport components.geofence_utils_v2 as geofence_utils  # CRITICAL: Use V2, NOT V1"
        prompt += "\n# FORBIDDEN: Do NOT use 'import components.geofence_utils' - MUST use geofence_utils_v2"
    if has_master_search:
        prompt += "\nimport components.master_search as master_search  # NOT 'from components import master_search'"
    
    prompt += "\n\nCRITICAL OUTPUT REQUIREMENT: Ensure the script produces a dictionary (row) with the correct keys."
    if output_config and output_config.get('isDynamicUI'):
        ui_mapping = output_config.get('uiMapping', [])
        prompt += "\nFor the UI Progress grid, ensure these keys exist exactly as specified:"
        for m in ui_mapping:
             prompt += f"\n- '{m['colName']}': {m['logic']} (Source: {m['value']})"
        prompt += "\nCRITICAL: Do NOT create duplicate output keys with minor variations (e.g. 'Farmer ID' and 'FarmerID'). If 'Farmer ID' is required by the UI, use ONLY that key. Do not add 'FarmerID' as a separate key."
    prompt += _response_mapping_rules(output_config)

    if output_columns:
        if isinstance(output_columns, str):
            out_cols_list = [c.strip() for c in output_columns.split(',') if c.strip()]
        else:
            out_cols_list = output_columns
        prompt += "\nFor the Excel Results Sheet, ensure these output keys are populated in the 'row' dictionary exactly as specified:"
        for col in out_cols_list:
            prompt += f"\n- '{col}': Populated when the description instructs to write/record to this column name."
             
    prompt += """\n\nCRITICAL LOGGING REQUIREMENTS:
1. SUPPORT APIs (User lookup, Geofence, Master data) - MUST ALWAYS LOG:
   - ALWAYS add minimal logging for these APIs
   - Format: print(f"[LOOKUP_TYPE] {input} → Result: {output_summary}")
   - Example: print(f"[USER_LOOKUP] {user_name} → ID: {user_id or 'Not Found'}")
   - Example: print(f"[GEOFENCE] {location} → lat={lat:.6f}, lng={lng:.6f}")
   - DO NOT print full API request/response bodies, just the summary
   - These logs are CRITICAL for debugging - do not skip them

2. MAIN/FINAL API call (the primary purpose of the script, e.g., Create Farmer):
   - DO NOT add manual [API_DEBUG] print statements
   - The automatic wrapper will handle detailed logging for the main API

3. GENERAL:
   - Keep log output concise but informative
   - Always log the outcome of lookups (found/not found)
   - Always log coordinates from geofence calls
   - Python 3.10 Compatibility: Reusing the same quote character inside an f-string expression (e.g. f'Farmer not found: {result['message']}') is a SyntaxError in Python 3.10. ALWAYS alternate quote characters (e.g. use double quotes inside single-quoted f-strings: f'Farmer not found: {result["message"]}', or use triple quotes/regular formatting).

2. CRITICAL PAYLOAD HANDLING (Multipart/DTO vs JSON):
   - CHECK if the API Step URL or Description implies a Multipart/DTO upload (vs standard JSON).
   - Signals: "Payload Type: DTO_FILE", "Multipart", "upload", "file".
   - IF MULTIPART/DTO:
     - ❌ STRICTLY FORBIDDEN: DO NOT use `json=payload` or `data=json.dumps(payload)`.
     - ❌ STRICTLY FORBIDDEN: DO NOT set `Content-Type: application/json` header manually.
     - ✅ MUST USE `files` parameter.
     - Code Pattern:
       ```python
       payload_data = { ... } # Construct dictionary
       # Wrap in Multipart 'dto' - CRITICAL STRUCTURE
       files = {
           'dto': (None, json.dumps(payload_data), 'application/json')
       }
       # Execute
       response = requests.post(url, headers={'Authorization': f'Bearer {builtins.token}'}, files=files)
       ```
   - IF STANDARD JSON:
     - Use `requests.post(url, json=payload, ...)`

3. CRITICAL SUCCESS CONDITION:
   - APIs may return 200 (OK) or 201 (Created) for success.
   - ALWAYS check `if response.ok:` or `if response.status_code in [200, 201]:`.
   - ❌ DO NOT check `if response.status_code == 200:` (This causes false failures for 201).

4. CRITICAL DATA VALIDATION - PHONE NUMBERS:
   - If the input description mentions 'Phone Number' or 'Mobile Number', YOU MUST ENFORCE STRICT FORMATTING.
   - The allowed format is exact: "91 9876543210" or "91-9876543210" (Country Code [space/hyphen] Mobile Number).
   - Validation Logic (Python):
     ```python
     phone_raw = str(row.get('Phone Number', '')).strip()
     if ' ' in phone_raw:
         parts = phone_raw.split(' ')
     elif '-' in phone_raw:
         parts = phone_raw.split('-')
     else:
         row['Result'] = 'Fail' # Or 'Status' based on script convention
         # CRITICAL: Use this EXACT error message format
         row['Response'] = 'Invalid phone number format. Required in 91 9876543210' 
         return row

     if len(parts) != 2:
         row['Result'] = 'Fail'
         row['Response'] = 'Invalid phone number format. Required in 91 9876543210'
         return row

     country_code = "+" + parts[0]
     mobile_number = parts[1]
     ```
   - Use `country_code` and `mobile_number` in your API payload.
   - Do NOT default to +91 if the format is wrong. FAIL THE ROW."""
    
    # Add thread_utils requirements if multithreaded
    if is_multithreaded:
        prompt += """\n\nCRITICAL THREAD_UTILS UPDATE:
1. FUNCTION SIGNATURE: process_row MUST be 'def process_row(row)' - takes ONLY row parameter.
2. ACCESSING TOKEN/ENV_CONFIG: Use builtins.token and builtins.env_config (injected by thread_utils).
3. RUN FUNCTION: return thread_utils.run_in_parallel(process_func=process_row, items=data, token=token, env_config=env_config)
4. IMPORT: Ensure 'import builtins' is at the top.
5. REMOVE any (row, token, env_config) signatures - use (row) only.
6. THREAD SAFETY: Use '_lock = thread_utils.create_lock()' for shared caches."""
    
    # ALWAYS add Master Search instructions - CRITICAL for any data lookup
    prompt += """\n\nCRITICAL MASTER SEARCH UPDATE:
🚨 FORBIDDEN: DO NOT write custom API calls for user, farmer, soiltype, irrigationtype, or any master data lookups.
You MUST use the master_search component for ALL master data lookups, UNLESS a step explicitly specifies to use a provided ID directly (e.g. "attribute 'assignedTo.id' using column 'AssignedTo User ID'") and there is no MASTER lookup step defined for that entity. In that case, map the column's value directly to the payload's ID field (e.g. `row.get('AssignedTo User ID')`) and do NOT call or import master_search. If a name field is also needed by the payload but not provided in the columns, use a placeholder name like `f"User_{assigned_to_user_id}"` or `None`.

1. IMPORT: Ensure 'import components.master_search as master_search' is at the top
3. INITIALIZE CACHES (🚨 MODULE LEVEL ONLY - TOP OF SCRIPT):
   - ❌ WRONG: `def run(...): _soiltype_list = ...`
   - ✅ RIGHT: `_soiltype_list = ...` (at top of script)
   - _user_cache = {} for search mode, _soiltype_list = master_search.fetch_all('soiltype', builtins.env_config) for once mode
4. LOOKUP PATTERN (ONCE mode):
   ```python
   result = master_search.lookup_from_cache(_soiltype_list, 'name', row.get('SoilType'), 'id')
   ```
6. MANDATORY LOGIC REPLACEMENT (SEARCH mode - ALL MASTER TYPES):
   🚨 CRITICAL: This optimization applies to ALL search-mode master types (user, farmer, project, etc.)
   
   For EACH search-mode master type in your script, you MUST apply this bypass pattern:
   
   **STEP 1: Detect ID Column at Module Level**
   At the start of run() function, check if the first row has the ID column.
   The column name pattern is typically: '{MasterTypeName}_id' or '{OutputFieldName}'
   
   Examples:
   - For 'user' master → Check for 'UserID' or 'AssignedTo_id' column
   - For 'farmer' master → Check for 'Farmer Name_id' or 'FarmerID' column
   - For 'project' master → Check for 'Project_id' or 'ProjectID' column
   
   **STEP 2: Apply Conditional Logic in process_row()**
   
   ```python
   # EXAMPLE 1: User Master Type
   # At start of run() function (MODULE LEVEL):
   _use_provided_user_ids = bool(data and data[0].get('UserID'))
   
   # Inside process_row(row):
   if _use_provided_user_ids:
       # STRICT MODE: Use provided ID, fail if missing.
       user_id = row.get('UserID')
       if not user_id:
           row['Status'] = 'Fail'
           row['Response'] = 'UserID is empty (Strict Mode)'
           print(f"[USER_LOOKUP] {assigned_to_name} → ID: Not Found (Empty in Strict Mode)")
           return row
       print(f"[USER_LOOKUP] {assigned_to_name} → ID: {user_id} (Provided)")
   else:
       # FALLBACK MODE: Perform Search
       result = master_search.search('user', assigned_to_name, builtins.env_config, _user_cache)
       if not result['found']:
           row['Status'] = 'Fail'
           row['Response'] = result['message']
           return row
       user_id = result['value']
   
   # EXAMPLE 2: Farmer Master Type
   # At start of run() function (MODULE LEVEL):
   _use_provided_farmer_ids = bool(data and data[0].get('Farmer Name_id'))
   
   # Inside process_row(row):
   if _use_provided_farmer_ids:
       # STRICT MODE: Use provided ID, fail if missing.
       farmer_id = row.get('Farmer Name_id')
       if not farmer_id:
           row['Status'] = 'Fail'
           row['Response'] = 'Farmer Name_id is empty (Strict Mode)'
           print(f"[FARMER_LOOKUP] {farmer_name} → ID: Not Found (Empty in Strict Mode)")
           return row
       print(f"[FARMER_LOOKUP] {farmer_name} → ID: {farmer_id} (Provided)")
   else:
       # FALLBACK MODE: Perform Search
       result = master_search.search('farmer', farmer_name, builtins.env_config, _farmer_cache)
       if not result['found']:
           row['Status'] = 'Fail'
           row['Response'] = result['message']
           return row
       farmer_id = result['value']
   ```
   
   🚨 CRITICAL RULES:
   - Apply this pattern to EVERY search-mode master in your script (user, farmer, project, etc.)
   - The bypass variable name should be: `_use_provided_{master_type}_ids`
   - ALWAYS add the print statement for logging whether ID was provided or searched
   - Initialize the bypass flag at the START of run() function, NOT inside process_row()
   
5. REMOVE any custom /services/user/api/users or /services/authorization API calls
6. REMOVE any requests.get() for user/farmer lookups - replace with master_search.search()
7. master_search handles: path variables, company_id injection, query parameters, caching"""

    # DYNAMIC PROMPT INJECTION FOR DTO
    if "DTO_FILE" in description or "multitype" in description.lower():
         prompt += "\n\n🚨🚨🚨 SPECIAL OVERRIDE: DTO_FILE PAYLOAD DETECTED 🚨🚨🚨"
         prompt += "\nOne of your API steps requires 'DTO_FILE'."
         prompt += "\nYou MUST use `requests.post(..., files={'dto': (None, json.dumps(payload), 'application/json')})`."
         prompt += "\nDO NOT use `json=payload`. This will fail the request."
         prompt += "\nThis is the MOST IMPORTANT requirement for this script."

    
    success, content, err = _call_ai(prompt)
    
    # Post-processing: Fix API key name for geofence operations (same as generate_script)
    if success and 'geofence_utils' in content:
        content = content.replace(
            "builtins.env_config.get('google_api_key')",
            "builtins.env_config.get('Geocoding_api_key')"
        )
        content = content.replace(
            'builtins.env_config.get("google_api_key")',
            'builtins.env_config.get("Geocoding_api_key")'
        )
        content = content.replace(
            "env_config.get('google_api_key')",
            "env_config.get('Geocoding_api_key')"
        )
        content = content.replace(
            'env_config.get("google_api_key")',
            'env_config.get("Geocoding_api_key")'
        )
    
    header = _get_ist_header('AI Updated')
    
    # [CONFIG INJECTION]
    header += f"\n# CONFIG: enableGeofencing = {str(enable_geofencing)}"
    header += f"\n# CONFIG: allowAdditionalAttributes = {str(allow_additional_attributes)}"
    
    if input_columns:
        col_str = ', '.join(input_columns) if isinstance(input_columns, list) else str(input_columns)
        header += f"\n# EXPECTED_INPUT_COLUMNS: {col_str}"

    if not success:
        raise GenerationError(err or "Script update failed.")
    _validate_generated_code(content, get_active_provider())
    return f"{header}\n{content}"

if __name__ == "__main__":
    try:
        raw_data = sys.stdin.read()
        if not raw_data.strip():
            sys.exit(0)
        data = json.loads(raw_data)

        # Read-only mode used by /api/config/ai-provider to populate the UI dropdown.
        if data.get('action') == 'provider_status':
            print(json.dumps(provider_status()))
            sys.exit(0)

        desc = data.get('generationPrompt', data.get('description', ''))
        ex_code = data.get('existing_code', '')
        cols = data.get('inputColumns', '')
        mt = data.get('isMultithreaded', True)
        attr = data.get('allowAdditionalAttributes', False)
        geo = data.get('enableGeofencing', False)
        out_conf = data.get('outputConfig', None)
        out_cols = data.get('outputColumns', '')
        
        if ex_code: print(json.dumps({"status":"success", "script": update_script_with_ai(ex_code, desc, mt, cols, attr, geo, out_conf, out_cols)}))
        else: print(json.dumps({"status":"success", "script": generate_script(desc, mt, cols, attr, geo, out_conf, out_cols)}))
    except Exception as e:
        print(json.dumps({"status":"error", "message":str(e)}))
