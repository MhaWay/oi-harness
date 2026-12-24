# Contributing to OI

Start with the [local run](README.md) on a clean profile. Use the default
branch for public instructions. Keep the gateway on loopback. Use synthetic
data and a test account. Do not post credentials, screenshots with QR codes,
chat history, private prompts, client files or raw traces.

## Pick a first task

- **No model or GPU required.** Run the health check. Report the first confusing
  instruction and a suggested replacement using [the field report](https://github.com/MhaWay/oi-harness/issues/new?template=field-report.md).
- **Local inference.** Reproduce a public task on a second machine. Include
  the commit, model, quantization, runtime, warm-up, sample size, median time
  and failures. Compare like with like and label estimates.
- **Code.** Pick an unclaimed issue, describe the smallest test that fails,
  and propose one change. In your pull request include reproduction steps,
  the test command and result, and any change in permissions or persistence.

Search existing issues first. Add a reproduction to an existing report
instead of opening a duplicate. Keep discussion respectful and technical.
For suspected vulnerabilities use a private reporting channel with the
maintainer. Never put exploit details or personal data in a public issue.

## Review and licensing

MhaWay reviews releases, permissions, partnerships and licensing. A bot can
prepare triage and patches. A maintainer reviews public replies and merges.
Identify substantial AI assistance and verify generated changes yourself.

Submit only work you are entitled to contribute. Unless explicitly stated
otherwise, contributions intentionally submitted for inclusion are under
[Apache License 2.0](LICENSE), section 5. Identify third-party code and retain
its notices. No copyright assignment is requested.
