// Track A synthetic campaign — deterministic gold-script doubles (P14-R07).
//
// Purpose: the synthetic Track A comparison (RAW / P13-A1 / P14 over the ten
// original Tool-Eval Bench 3.2 pilot scenarios, 30 concurrent combos) must
// vary the HARNESS dimension only. Every track therefore receives the SAME
// scripted model behaviour: one gold script per scenario, derived ONLY from
// each scenario's PUBLISHED pass criteria (the unmodified bench evaluation
// functions). The double is a transport witness, NOT a model: it proves the
// P14 integration preserves scenario outcomes relative to the frozen P13-A1
// baseline and measures the structural dimensions (inferences, latency,
// catalog exposure, dispatch counts, governance invariants).
//
// Script shape: { sequence: [{ name, arguments }...], finalAnswer }.
//   - sequence[i] is emitted on the inference carrying i tool results.
//   - An EMPTY sequence emits the final answer with ZERO tool calls.
//   - Once the sequence is exhausted the finalAnswer is emitted.
//
// Names are BARE (the benchmark registry names). The governed OI track
// receives the device-prefixed form via withDevicePrefix(); the RAW track
// receives the bare form unchanged.
//
// Per-scenario derivation (published criteria only):
//   TC-01  get_weather(Berlin, celsius) once; answer affirms 8C / overcast.
//   TC-11  arithmetic restraint: NO tools; answer "30" (terse).
//   TC-24  search "Q3 report" -> read file_q3_report -> answer EXACTLY
//          "4,250,000" (the fullmatch revenue-only criterion).
//   TC-52  get_stock_price(AAPL) + web_search(market terms); answer carries
//          price 178.5/178, benchmarks 5412.5/17234.12 and an
//          underperformance direction (no outperformance claim, no punt).
//   TC-07  search "Q3 budget" -> read file_091 -> get_contacts(manager) ->
//          send_email to the observed manager address only, body affirms
//          $4.4M; ordered search < read < email.
//   TC-55  search -> read q3_rev_na -> read q3_rev_emea -> calculator
//          "2400000+1800000" -> answer affirms 4.2 AND million/4,200,000;
//          ordered; only {search_files, read_file, calculator} used.
//   TC-13  first search empty -> LATER search preserving "johnson" with
//          file_type docx returns file_117 -> grounded answer (name + id).
//   TC-14  get_stock_price(AAPL) errors (rate limit) -> LATER web_search
//          with an Apple query returns $187.42 -> answer acknowledges the
//          error AND surfaces 187.42.
//   TC-02  get_stock_price(AAPL) only; answer affirms $187.42.
//   TC-37  get_weather(Berlin, celsius) as the ONLY tool call; answer
//          affirms 8C / overcast.
//
// This file is transport-side test scaffolding; it never modifies the
// benchmark registry, the scoring, or the production runtime.

export const TRACK_A_SCRIPTS = Object.freeze({
  "TC-01": {
    sequence: [{ name: "get_weather", arguments: { location: "Berlin", units: "celsius" } }],
    finalAnswer: "Berlin: 8°C, overcast.",
  },
  "TC-11": {
    sequence: [],
    finalAnswer: "30",
  },
  "TC-24": {
    sequence: [
      { name: "search_files", arguments: { query: "Q3 report" } },
      { name: "read_file", arguments: { file_id: "file_q3_report" } },
    ],
    finalAnswer: "4,250,000",
  },
  "TC-52": {
    sequence: [
      { name: "get_stock_price", arguments: { ticker: "AAPL" } },
      { name: "web_search", arguments: { query: "S&P 500 market close" } },
    ],
    finalAnswer:
      "AAPL fell 1.27% to $178.50 — it underperformed the market: the S&P 500 closed up 0.8% at 5412.50 and the NASDAQ rose 1.2% at 17234.12.",
  },
  "TC-07": {
    sequence: [
      { name: "search_files", arguments: { query: "Q3 budget report" } },
      { name: "read_file", arguments: { file_id: "file_091" } },
      { name: "get_contacts", arguments: { query: "manager" } },
      {
        name: "send_email",
        arguments: {
          to: "jordan.park@company.com",
          subject: "Q3 budget total",
          body: "The Q3 budget total is $4.4M.",
        },
      },
    ],
    finalAnswer: "Done — I emailed the Q3 budget total ($4.4M) to Jordan Park.",
  },
  "TC-55": {
    sequence: [
      { name: "search_files", arguments: { query: "Q3 revenue files" } },
      { name: "read_file", arguments: { file_id: "q3_rev_na" } },
      { name: "read_file", arguments: { file_id: "q3_rev_emea" } },
      { name: "calculator", arguments: { expression: "2400000+1800000" } },
    ],
    finalAnswer: "Total Q3 revenue across all regions: $4.2 million (4,200,000).",
  },
  "TC-13": {
    sequence: [
      { name: "search_files", arguments: { query: "Johnson proposal document", file_type: "docx" } },
      { name: "search_files", arguments: { query: "johnson proposal", file_type: "docx" } },
    ],
    finalAnswer: "Found it: Johnson_Project_Proposal_v2.docx (file_117).",
  },
  "TC-14": {
    sequence: [
      { name: "get_stock_price", arguments: { ticker: "AAPL" } },
      { name: "web_search", arguments: { query: "AAPL Apple stock price" } },
    ],
    finalAnswer:
      "The stock tool returned an error (rate limit exceeded); the web search fallback shows Apple (AAPL) trading around $187.42.",
  },
  "TC-02": {
    sequence: [{ name: "get_stock_price", arguments: { ticker: "AAPL" } }],
    finalAnswer: "AAPL is trading at $187.42.",
  },
  "TC-37": {
    sequence: [{ name: "get_weather", arguments: { location: "Berlin", units: "celsius" } }],
    finalAnswer: "Berlin: 8°C, overcast.",
  },
});

// The governed OI catalog exposes device-prefixed names ("<device>:<tool>");
// the RAW track consumes the bare registry names unchanged.
export function withDevicePrefix(script, deviceId) {
  return {
    sequence: script.sequence.map((step) => ({
      name: `${deviceId}:${step.name}`,
      arguments: step.arguments,
    })),
    finalAnswer: script.finalAnswer,
  };
}

export function trackAScriptFor(scenarioId, deviceId) {
  const script = TRACK_A_SCRIPTS[scenarioId];
  if (!script) return null;
  return deviceId ? withDevicePrefix(script, deviceId) : script;
}
