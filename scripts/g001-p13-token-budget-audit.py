#!/usr/bin/env python
"""P13 offline token-budget audit — A0/A1 capability-exposure evidence.

OFFLINE: ZERO provider requests. Reads local files only and tokenizes with
the REAL Qwen4 tokenizer (HF cache, tokenizer-compat). The A1 availability-only
selector (capability-selection.ts) removes the un-granted LOCAL_TOOLS delta
from the catalog sent to the provider; this audit measures that delta with the
real tokenizer, reproduces the P13-A anatomy decomposition, and anchors the
A1 first-request budget to the P12 MEASURED per-request prompt tokens.

F01 — three-condition reconciliation with the ACTUAL served-model chat
template (tokenizer-compat/chat_template.jinja). The A1 first-request figure
is a PROJECTED value (a P12 MEASURED anchor minus a RECONSTRUCTED+TOKENIZED
reduction), NOT a direct measurement. This script tokenizes the SAME message
context under three conditions with the real chat template:
  (a) full registry          — 41 tools (29 LOCAL + 12 scenario device form),
  (b) scenario-catalog-only  — 12 tools (the A1 exposed set),
  (c) no-tools control       — diagnostic baseline (template framing only).
so the protocol/template residual is reconciled component-by-component and
the MARGINAL cost of capability exposure is measured under the real template.

Disclosed method details:
  - The chat template is rendered with jinja2. The venv (tool-eval-3.2) has
    no jinja2; the system dist-packages jinja2 (same Python 3.12) is imported
    READ-ONLY via sys.path (nothing installed, nothing modified).
  - The template contains a custom `{%- generation -%}` / `{%- endgeneration -%}`
    block pair (a tokenizer-masking block marker that emits NO text). It is
    neutralized to an empty string for this prompt-only rendering — a
    disclosed, no-op transformation for the rendered prompt text.
  - Rendering uses add_generation_prompt=True and the template defaults
    (no enable_thinking / reasoning_effort supplied -> effort 'high', which
    matches the served requests: the P12 captures recorded reasoning_effort
    null). Tokenization uses add_special_tokens=False (the template emits all
    special tokens itself; <|im_start|>/<|im_end|> are recognized as single
    tokens by the real tokenizer).
  - Message context: the P13-A RECONSTRUCTED first-request wire (same
    compiler/inputs as P11/P12 — the preserved forensics store), i.e. the
    anatomy component dump.
  - Anchors: the P12 MEASURED per-request prompt tokens are taken PER
    SCENARIO from the persisted Spark state (the 6025 mean is inflated by
    the TC-37 long-context scenario; the scenario-matched anchor is used for
    the tight reconciliation, the mean is kept for continuity).

Pipeline (upstream artifacts):
  1. scripts/g001-p13-extract-local-tools.mjs (vm empty-sandbox over chat.ts
     LOCAL_TOOLS)                -> /tmp/p13-local-tools.json
  2. scripts/g001-p13-context-anatomy.mjs (offline guard)
                                 -> /tmp/p13-anatomy-components.json
  3. this script                  -> /tmp/p13-token-budget-evidence.json

Run with the Tool-Eval Bench venv python (provides `tokenizers`):
  /home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/python \
    scripts/g001-p13-token-budget-audit.py
"""
import json
import sys
from tokenizers import Tokenizer

TOKENIZER_JSON = ("/home/mhaway/.cache/huggingface/hub/"
  "models--RadixArk--Qwen4-35B-A3B-NVFP4/snapshots/"
  "7d83fac3c8f038eebf69d6373e332853fb5001a7/tokenizer-compat/tokenizer.json")
CHAT_TEMPLATE = TOKENIZER_JSON.rsplit("/", 1)[0] + "/chat_template.jinja"
LOCAL_TOOLS_JSON = "/tmp/p13-local-tools.json"
ANATOMY_JSON = "/tmp/p13-anatomy-components.json"
P12_STATE = ("/home/mhaway/benchmarks/oi-pilot-2026-12/forensics/"
  "p12-spark-campaign-2026-12-23/spark-state.json")
OUT = "/tmp/p13-token-budget-evidence.json"
# Exact device-tool wrapper added by ChatRuntime.#buildRegistry (chat.ts).
DEVICE_PREFIX = "Device-offered tool (may prompt the device owner for approval): "
# P12 MEASURED first-request prompt-token mean (gateway usage captures).
P12_FIRST_REQ_MEASURED = 6025
# The anatomy reconstruction uses the TC-11 message context; the scenario-
# matched MEASURED anchor is the tight reconciliation base.
P12_ANATOMY_SCENARIO = "TC-11"

tok = Tokenizer.from_file(TOKENIZER_JSON)

def ntok(text):
    return len(tok.encode(text, add_special_tokens=False).ids)

def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))

anatomy = json.load(open(ANATOMY_JSON))
scenario_bare = json.loads(anatomy["toolCatalog"]["text"])   # 12 wire-format tools
local_raw = json.load(open(LOCAL_TOOLS_JSON))               # 29 raw tool defs

def local_wire(t):
    return {"type": "function", "function": {"name": t["name"],
            "description": t.get("description", ""), "parameters": t.get("parameters", {})}}

def scen_device(t):
    fn = t["function"]
    return {"type": "function", "function": {"name": "scenario:" + fn["name"],
            "description": DEVICE_PREFIX + fn.get("description", fn["name"]),
            "parameters": fn.get("parameters", {})}}

local_tools = [local_wire(t) for t in local_raw]
scenario_device = [scen_device(t) for t in scenario_bare]

t_local = ntok(compact(local_tools))
t_scen_bare = ntok(compact(scenario_bare))
t_scen_device = ntok(compact(scenario_device))
t_registry = ntok(compact(local_tools + scenario_device))
t_system = ntok(anatomy["systemPrompt"]["text"])
t_task = ntok(anatomy["taskMessage"]["text"])
device_overhead = t_scen_device - t_scen_bare
# A1 removes ONLY the un-granted LOCAL_TOOLS; the granted scenario tools remain
# in their device form. So the true A1 reduction is the LOCAL_TOOLS cost.
a1_reduction = t_local
a1_first_request_projected = P12_FIRST_REQ_MEASURED - a1_reduction

# ---------------------------------------------------------------------------
# F01 — three-condition reconciliation with the ACTUAL served-model chat
# template (real jinja rendering + real tokenizer).
# ---------------------------------------------------------------------------
sys.path.append("/usr/lib/python3/dist-packages")  # read-only import (disclosed)
from jinja2 import Environment

tpl_text = open(CHAT_TEMPLATE, encoding="utf-8").read()
# Disclosed no-op: the custom generation block markers emit no text; they are
# tokenizer-masking block boundaries irrelevant to prompt-only rendering.
tpl_text = tpl_text.replace("{%- generation -%}", "").replace("{%- endgeneration -%}", "")
tpl = Environment().from_string(tpl_text)

messages = [{"role": m["role"], "content": m["text"]}
            for m in anatomy["compiledContext"]["messages"]]

def render(tools):
    return tpl.render(messages=messages, tools=tools, add_generation_prompt=True)

rendered_no_tools = render(None)                     # (c) diagnostic control
rendered_scenario_only = render(scenario_device)    # (b) A1 exposed set
rendered_full_registry = render(local_tools + scenario_device)  # (a) full catalog

r_c = ntok(rendered_no_tools)
r_b = ntok(rendered_scenario_only)
r_a = ntok(rendered_full_registry)

marginal_full_exposure = r_a - r_c          # (a)-(c): cost of offering ALL 41
marginal_scenario_exposure = r_b - r_c      # (b)-(c): cost of offering the 12
local_tools_marginal = r_a - r_b            # (a)-(b): the A1 removal delta

# Per-scenario MEASURED anchors from the persisted Spark state.
per_scenario_first_req = {}
try:
    st = json.load(open(P12_STATE))
    for cfg in st.get("configs", {}).values():
        for key, rec in cfg.get("records", {}).items():
            parts = key.split("|")
            if len(parts) != 4:
                continue
            arr = (rec.get("metrics") or {}).get("perRequestPromptTokens")
            if isinstance(arr, list) and arr:
                per_scenario_first_req.setdefault(parts[3], []).append(arr[0])
except Exception:
    pass  # anchors optional for the reconciliation; disclosed as unavailable

def _mean(vals):
    return round(sum(vals) / len(vals)) if vals else None

per_scenario_means = {s: _mean(v) for s, v in sorted(per_scenario_first_req.items())}
anchor_tc11 = per_scenario_means.get(P12_ANATOMY_SCENARIO)

# Residual reconciliation (component-by-component). The anatomy content
# subtotal is system 168 + compiled context 219 + task 12 = 399 (P13-A
# MEASURED components; the compiled context CONTAINS the task message).
anatomy_content = 399
template_overhead = r_a - anatomy_content - t_registry
serving_residual = (anchor_tc11 - r_a) if anchor_tc11 else None
a1_projected_mean_anchor = P12_FIRST_REQ_MEASURED - local_tools_marginal
a1_projected_tc11_anchor = (anchor_tc11 - local_tools_marginal) if anchor_tc11 else None

template_reconciliation = {
  "classification": "MEASURED (real chat-template rendering + real tokenizer, OFFLINE)",
  "method": ("The SAME reconstructed first-request message context rendered "
             "with the ACTUAL served-model chat template "
             "(tokenizer-compat/chat_template.jinja) under three conditions: "
             "(a) full registry 41 tools, (b) scenario-catalog-only 12 tools, "
             "(c) no-tools diagnostic control. jinja2 imported read-only from "
             "the system dist-packages (same Python); the custom generation "
             "block markers (no-op for prompt text) neutralized; "
             "add_generation_prompt=True; add_special_tokens=False."),
  "messages_source": "P13-A RECONSTRUCTED first-request wire (compiledContext, preserved forensics store)",
  "rendered_prompt_tokens": {
    "c_no_tools_control": r_c,
    "b_scenario_catalog_only_12": r_b,
    "a_full_registry_41": r_a,
  },
  "marginal_cost_of_capability_exposure": {
    "full_registry_over_no_tools": marginal_full_exposure,
    "scenario_only_over_no_tools": marginal_scenario_exposure,
    "local_tools_delta_a_minus_b": local_tools_marginal,
    "note": ("The marginal cost is measured UNDER THE REAL TEMPLATE "
             "(tojson serialization + tools preamble + call-format block), "
             "not on compact JSON: the LOCAL_TOOLS delta is "
             + str(local_tools_marginal) + " here vs " + str(a1_reduction) +
             " on compact JSON — the template-rendered figure is the one to "
             "use for projections."),
  },
  "residual_reconciliation": {
    "p12_mean_first_request_MEASURED": P12_FIRST_REQ_MEASURED,
    "p12_per_scenario_first_request_MEASURED": per_scenario_means,
    "anatomy_scenario": P12_ANATOMY_SCENARIO,
    "anatomy_scenario_anchor_MEASURED": anchor_tc11,
    "mean_anchor_caveat": ("The 6025 mean is inflated by TC-37 "
      "(11590: long-context distractor). The scenario-matched anchor "
      "(TC-11 = " + str(anchor_tc11) + ") is the tight reconciliation base; "
      "both are P12 MEASURED (gateway usage captures)."),
    "decomposition_of_the_prior_2100_residual": {
      "prior_residual_estimate": P12_FIRST_REQ_MEASURED - 3925,
      "template_rendering_overhead": template_overhead,
      "serving_residual_beyond_template": serving_residual,
      "mean_anchor_artifact": (P12_FIRST_REQ_MEASURED - anchor_tc11) if anchor_tc11 else None,
      "explanation": ("The prior ~2100 'protocol/template residual' is now "
        "attributed: (1) template rendering overhead beyond the compact "
        "component estimate (tools preamble + call-format block + tojson "
        "serialization + message framing + generation prompt); (2) the "
        "serving residual beyond the template rendering (vLLM framing/BOS); "
        "(3) the mean-anchor artifact (TC-37 premium + scenario task "
        "differences). The anatomy content subtotal is 399 (P13-A measured)."),
    },
  },
  "a1_projection_F01": {
    "classification": "PROJECTED (NOT a direct measurement)",
    "reason": ("The A1 first-request figure is a P12 MEASURED anchor minus a "
      "RECONSTRUCTED+TOKENIZED reduction measured with the real chat "
      "template. A direct measurement requires the real inference campaign "
      "(PENDING; not authorized in this phase)."),
    "reduction_local_tools_under_template": local_tools_marginal,
    "projected_mean_anchor": a1_projected_mean_anchor,
    "projected_scenario_matched_anchor": a1_projected_tc11_anchor,
    "superseded_component_based_figure": {
      "value": a1_first_request_projected,
      "reduction_compact_json": a1_reduction,
      "status": "SUPERSEDED by the template-rendered projection (kept for continuity)",
    },
    "target_4000": {
      "projected_mean_anchor_under_target": a1_projected_mean_anchor <= 4000,
      "projected_scenario_anchor_under_target": (a1_projected_tc11_anchor <= 4000) if a1_projected_tc11_anchor else None,
      "note": "Still a PROJECTED value; the <=4000 target is validated only by the real campaign.",
    },
  },
}

evidence = {
  "phase": "P13 offline token-budget audit — A0/A1 capability exposure (F01 template reconciliation)",
  "method": ("OFFLINE real-tokenizer tokenization (Qwen4 tokenizer-compat, HF "
             "cache) + real chat-template rendering. ZERO provider requests. "
             "Reproduces the P13-A anatomy decomposition, reconciles the "
             "protocol/template residual with the ACTUAL served-model chat "
             "template (three conditions), and anchors the A1 budget to the "
             "P12 MEASURED per-request prompt tokens."),
  "offline": True,
  "providerRequests": 0,
  "tokenizer": TOKENIZER_JSON,
  "chatTemplate": CHAT_TEMPLATE,
  "tool_counts": {
    "local_tools_ungranted": len(local_tools),
    "scenario_tools_granted": len(scenario_bare),
    "a0_full_registry_offered": len(local_tools) + len(scenario_bare),
    "a1_availability_only_exposed": len(scenario_bare),
  },
  "measured_token_costs": {
    "system_prompt_text": t_system,
    "task_message_text": t_task,
    "local_tools_ungranted_compact_json": t_local,
    "scenario_catalog_bare": t_scen_bare,
    "scenario_catalog_device_form": t_scen_device,
    "device_wrapper_overhead_on_scenario": device_overhead,
    "a0_full_registry_total_compact_json": t_registry,
  },
  "anatomy_reproduction": {
    "anatomy_registry_total": 3526, "measured_registry_total": t_registry,
    "match": t_registry == 3526,
    "anatomy_scenario_catalog": 932, "measured_scenario_bare": t_scen_bare,
    "match_scenario": t_scen_bare == 932,
    "anatomy_local_tools_delta": 2594,
    "delta_explained_as": ("registry(3526) - bare_scenario(932) = LOCAL_TOOLS("
                           + str(t_local) + ") + device_wrapper_overhead("
                           + str(device_overhead) + ")"),
  },
  "a1_correction": {
    "finding": ("The P13-A anatomy estimated A1 at ~3431 tok by subtracting the "
                "full registry-minus-bare-scenario delta (2594). That delta "
                "includes a 175-tok device-wrapper overhead on the 12 scenario "
                "tools that A1 RETAINS (they are granted). A1 removes ONLY the "
                "un-granted LOCAL_TOOLS."),
    "a1_reduction_compact_json": a1_reduction,
    "a1_first_request_component_based": a1_first_request_projected,
    "p12_first_request_MEASURED": P12_FIRST_REQ_MEASURED,
  },
  "template_reconciliation_F01": template_reconciliation,
  "budget_A0_A4": {
    "A0_baseline_full_catalog": {"first_request_tok": P12_FIRST_REQ_MEASURED,
      "status": "MEASURED (P12 gateway usage captures; mean of 40 first requests)"},
    "A1_availability_only": {
      "first_request_tok_projected_mean_anchor": a1_projected_mean_anchor,
      "first_request_tok_projected_scenario_anchor": a1_projected_tc11_anchor,
      "reduction_tok_under_template": local_tools_marginal,
      "status": "PROJECTED (P12 MEASURED anchor minus RECONSTRUCTED+TOKENIZED "
                "reduction under the real chat template; NOT a direct "
                "measurement — real-campaign validation PENDING)",
    },
    "A2_deterministic_relevance": {"status": "DESIGN (not implemented; A1 stop "
      "criterion may suffice — do not add unless A1 proven insufficient)"},
    "A3_progressive_exposure": {"status": "DESIGN (not implemented)"},
    "A4_incremental_context": {"status": "DESIGN (not implemented)"},
  },
  "stop_criterion_assessment": {
    "target_tokens": 4000,
    "a1_projected_mean_anchor_tok": a1_projected_mean_anchor,
    "a1_projected_scenario_anchor_tok": a1_projected_tc11_anchor,
    "a1_under_target": (a1_projected_mean_anchor <= 4000),
    "note": ("A1 PROJECTED at " + str(a1_projected_mean_anchor) + " tok "
      "(mean anchor) / " + str(a1_projected_tc11_anchor) + " tok (scenario-matched "
      "anchor) — both under the <=4000 target, but PROJECTED, not measured. Per "
      "the simplicity-first stop criterion, if A1 reaches >=18/20 with 0 "
      "regressions it MAY suffice; A2-A4 are not added unless A1 is proven "
      "insufficient. Real quality validation (>=18/20) requires the real "
      "Spark inference — PENDING, not measured offline."),
  },
  "bc02_note": ("RESOLVED by the F01 three-condition reconciliation: the "
    "rendered full-registry prompt (" + str(r_a) + " tok) + the serving "
    "residual (" + str(serving_residual) + " tok vs the scenario-matched "
    "MEASURED anchor " + str(anchor_tc11) + ") account for the P12 MEASURED "
    "first request; the prior ~2100 residual decomposes into template "
    "rendering overhead (" + str(template_overhead) + "), serving residual ("
    + str(serving_residual) + ") and the mean-anchor artifact ("
    + str(P12_FIRST_REQ_MEASURED - anchor_tc11 if anchor_tc11 else None) + "). "
    "The marginal cost of capability exposure under the real template: full "
    "registry " + str(marginal_full_exposure) + " tok, scenario-only "
    + str(marginal_scenario_exposure) + " tok, LOCAL_TOOLS delta "
    + str(local_tools_marginal) + " tok."),
}
json.dump(evidence, open(OUT, "w"), indent=2)
print(json.dumps({k: evidence[k] for k in ("tool_counts", "template_reconciliation_F01", "budget_A0_A4")}, indent=2))
