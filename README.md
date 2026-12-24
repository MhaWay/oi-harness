# OI

**One assistant, multiple devices, a shared history.**

OI runs on a machine you control. Its gateway, **O-Harness**, connects the web interface, CLI and companion devices to the same sessions, memory and tools. You can start a task at your desk and check its progress from your phone.

[Run locally](#run-locally) · [Explore the code](#explore-the-code) · [Operator reference](REFERENCE.md)

## Run locally

Use Node.js 23.6 or newer and pnpm. From the repository root, install the workspace and start the gateway on loopback.

```sh
pnpm install --frozen-lockfile
node packages/gateway/src/bin.ts --host 127.0.0.1 --port 8710 --tls off
```

Open [the dashboard](http://127.0.0.1:8710/) or check [gateway health](http://127.0.0.1:8710/health). A healthy gateway returns JSON with `"ok": true`. You can check this before configuring a model.

Keep the gateway running. In another terminal, try a memory lookup.

```sh
node packages/cli/src/bin.ts memory add "Use metric units for project reports" --subject user --port 8710
node packages/cli/src/bin.ts memory search "metric" --port 8710
```

This writes a persistent example to your local data directory (normally `~/.o-harness`). Configure a model provider before trying chat or delegating work.

## Working across devices

| When you want to… | Use |
| --- | --- |
| Pick up a conversation on another device | Shared sessions and the [mobile interface](http://127.0.0.1:8710/m) |
| Keep a preference across sessions | Temporal memory with searchable history |
| Delegate a task and follow its progress | Minions, with separate sessions and task dependencies |
| Run a tool on a particular machine | Device profiles, pairing and tool approvals |
| Diagnose an installation | [Doctor](REFERENCE.md#doctor-self-check), logs and monitoring |

The local example accepts connections from this machine only. For a second device, set up authentication, TLS and a trusted network first. Review tool permissions before enabling remote execution. Model requests go to the provider you configure.

## Explore the code

| Package | Responsibility |
| --- | --- |
| [Core](packages/core) | Agent logic, context and memory |
| [Gateway](packages/gateway) | Sessions, device connections and tool routing |
| [Protocol](packages/protocol) | Shared RPC messages and types |
| [CLI](packages/cli) | Terminal commands |
| [Local device plugin](plugins/device-local) | Tools on the gateway host |

Run `pnpm test` from the repository root for the core and gateway suites.

## Development status

OI is under active development. This guide describes the default branch. Work on recovering interrupted missions and verifying device actions is being evaluated separately. See the [operator reference](REFERENCE.md) for extended examples, development notes and deployment details.

## Community and support

[Try a first task](CONTRIBUTING.md) · [Community plan and sponsorship](COMMUNITY.md)

## License

OI and O-Harness are licensed under the [Apache License 2.0](LICENSE).
See [NOTICE](NOTICE). Earlier revisions published under the [MIT license](LICENSES/MIT-legacy.txt)
remain available under those terms. Third-party components retain their own licenses.
