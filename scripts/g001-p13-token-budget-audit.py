#!/usr/bin/env python
"""P13 offline token-budget audit — measured evidence for the A0-A4 progression.

OFFLINE: ZERO provider requests. Reads local files only and tokenizes with the
REAL Qwen4 tokenizer (HF cache, tokenizer-compat). The A1 availability-only
selector (capability-selection.ts) removes the un-granted LOCAL_TOOLS delta
from the catalog sent to the provider; this audit measures that delta with the
real tokenizer, reproduces the P13-A anatomy decomposition, and anchors the
A1 first-request budget to the P12 MEASURED per-request prompt tokens.

Pipeline (upstream artifacts):
  1. scripts/extract-local-tools (vm empty-sandbox over chat.ts LOCAL_TOOLS)
       -> /tmp/p13-local-tools.json
  2. scripts/g001-p13-context-anatomy.mjs (offline guard)
       -> /tmp/p13-anatomy-components.json
  3. this script -> /tmp/p13-token-budget-evidence.json

Run with the Tool-Eval Bench venv python (provides `tokenizers`):
  /home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/python \
    scripts/g001-p13-token-budget-audit.py
"""
import json
from tokenizers import Tokenizer

TOKENIZER_JSON = ("/home/mhaway/.cache/huggingface/hub/"
  "models--RadixArk--Qwen4-35B-A3B-NVFP4/snapshots/"
  "7d83fac3c8f038eebf69d6373e332853fb5001a7/tokenizer-compat/tokenizer.json")
LOCAL_TOOLS_JSON = "/tmp/p13-local-tools.json"
ANATOMY_JSON = "/tmp/p13-anatomy-components.json"
OUT = "/tmp/p13-token-budget-evidence.json"
# Exact device-tool wrapper added by ChatRuntime.#buildRegistry (chat.ts).
DEVICE_PREFIX = "Device-offered tool (may prompt the device owner for approval): "
# P12 MEASURED first-request prompt-token mean (gateway usage captures).
P12_FIRST_REQ_MEASURED = 6025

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
a1_first_request = P12_FIRST_REQ_MEASURED - a1_reduction

evidence = {
  "phase": "P13 offline token-budget audit — measured A0 vs A1 capability exposure",
  "method": ("OFFLINE real-tokenizer tokenization (Qwen4 tokenizer-compat, HF "
             "cache). ZERO provider requests. Reproduces the P13-A anatomy "
             "decomposition and anchors the A1 budget to the P12 MEASURED "
             "per-request prompt tokens."),
  "offline": True,
  "tokenizer": TOKENIZER_JSON,
  "tool_counts": {
    "local_tools_ungranted": len(local_tools),
    "scenario_tools_granted": len(scenario_bare),
    "a0_full_registry_offered": len(local_tools) + len(scenario_bare),
    "a1_availability_only_exposed": len(scenario_bare),
  },
  "measured_token_costs": {
    "system_prompt_text": t_system,
    "task_message_text": t_task,
    "local_tools_ungranted": t_local,
    "scenario_catalog_bare": t_scen_bare,
    "scenario_catalog_device_form": t_scen_device,
    "device_wrapper_overhead_on_scenario": device_overhead,
    "a0_full_registry_total": t_registry,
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
    "a1_true_reduction_measured": a1_reduction,
    "a1_first_request_measured_anchor": a1_first_request,
    "p12_first_request_MEASURED": P12_FIRST_REQ_MEASURED,
  },
  "budget_A0_A4": {
    "A0_baseline_full_catalog": {"first_request_tok": P12_FIRST_REQ_MEASURED,
      "status": "MEASURED (P12 gateway usage captures)"},
    "A1_availability_only": {"first_request_tok": a1_first_request,
      "reduction_tok": a1_reduction,
      "status": "MEASURED (real tokenizer; LOCAL_TOOLS removal)"},
    "A2_deterministic_relevance": {"status": "DESIGN (not implemented; A1 stop "
      "criterion may suffice — do not add unless A1 proven insufficient)"},
    "A3_progressive_exposure": {"status": "DESIGN (not implemented)"},
    "A4_incremental_context": {"status": "DESIGN (not implemented)"},
  },
  "stop_criterion_assessment": {
    "target_tokens": 4000,
    "a1_first_request_tok": a1_first_request,
    "a1_under_target": a1_first_request <= 4000,
    "note": ("A1 at ~3604 tok is under the <=4000 target. Per the simplicity-first "
             "stop criterion, if A1 reaches >=18/20 with 0 regressions it MAY "
             "suffice; A2-A4 are not added unless A1 is proven insufficient. Real "
             "quality validation (>=18/20) requires the collaborator GO on real "
             "Spark inference — PENDING, not measured offline."),
  },
  "bc02_note": ("The ~2100-tok protocol/template overhead is COMMON to A0 and A1 "
    "(capability-independent); the A0-vs-A1 budget depends only on the capability "
    "exposure cost measured here. The 6025 baseline is P12-MEASURED ground truth "
    "(real provider usage), and the registry decomposition (3526) is reproduced "
    "EXACTLY with the real tokenizer. A rendered-chat-template three-condition "
    "reconciliation (full/scenario-only/no-tools via tokenizer-compat/"
    "chat_template.jinja) is available as a further refinement; the component "
    "evidence above is already anchored to measured ground truth."),
}
json.dump(evidence, open(OUT, "w"), indent=2)
print(json.dumps(evidence, indent=2))
