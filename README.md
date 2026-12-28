# AgentFlow

Build visual AI workflows on your machine, watch branches run in parallel,
and decide what can happen next. AgentFlow saves each run as a snapshot so
you can inspect the inputs, decisions and results even after the graph changes.

![AgentFlow editor running a release workflow, pausing for review and showing the approved result](docs/release-brief.gif)

*Release brief · Demo in the actual interface, using synthetic data. The
worker runs the graph, streams events and waits for your decision. Model
responses and the tool action are simulated. No message is sent.*

## Quick Start

You need Docker with a recent Docker Compose plugin and internet access for
the first build (images and npm dependencies). From the repository root:

```sh
docker compose up --build -d --wait
```

Open [AgentFlow](http://127.0.0.1:43180). No Node installation, provider
account, API key or MCP server is needed. The default worker runs on an
internal network. Demo makes no external runtime calls and incurs no charges.

- **Explore a run:** on **Dashboard**, choose **View executions → Demo examples**.
  Filter by **Waiting**, open a run and choose **Review requests →**. Check
  **Demo · Simulation only**, inspect the action, then **Approve** or **Reject**.
  Follow the **Run** link for the result. Find the decision again under
  **Approvals → Demo examples**.
- **Start from a graph:** open **Workflows → Release brief · Demo** and press
  **Run**. The [walkthrough](#demo-walkthrough) explains each branch.

Stop with `docker compose down` (without `-v`). Start again with the same
command as above to keep your data and credentials.

> **Local use only.** This is a single-user workspace without authentication.
> Anyone who can reach the API can read data and make approval decisions.
> Keep it on loopback. Do not expose it through a public port or reverse proxy.

## Built-in Demo and existing workspaces

**Workflows** includes six editable local graphs: Release brief, Market
research, Support triage, Document review, Revenue report and Team planning.
**Save** changes your copy, not past snapshots. **My workflows** lists the
graphs you create, even if they share a name with an example.

**Agents**, **AI Providers** and **MCP Tools** open on a read-only catalog
of 12 agents, five simulated providers and 12 local tools. Select them in
the editor's **Inspector**. Tool arguments are editable; a simulated search,
query or message never accesses a real service. Built-ins take no keys,
connections or rates. A workflow with a built-in binding cannot run live.
Switch to **My workspace** to manage your own configurations.

The initial **Demo examples** history contains 180 runs across 30 days,
including failures and six waiting for review. These are stored snapshots,
not a rolling feed. Decisions update the examples. **Rerun snapshot** creates
a separate Demo run under **My runs** and requires a new decision at review.
Use **My runs** in Executions or Approvals for your own activity.

**Upgrading from AF-10:** keep the same Compose project name and both the
`data` and `credentials` volumes. Back them up together before upgrading,
then run the Quick Start command with the new code. Startup adds missing
graphs and examples by ID. It preserves edits to Release brief, same-name
user records, runs, decisions, configurations, keys and rates. Examples
use built-in snapshots, not your edited graphs. Restarting does not duplicate
the history or reset decisions, even if no requests are left pending.

## Demo walkthrough

The example prepares an update for the fictional Atlas release. Follow the
highlighted blocks in the editor and the events in **Console**.

```mermaid
flowchart TD
    T[Trigger] --> C[Context] --> P[Parallel]
    P --> A[AI Agent] --> M[Merge]
    P --> L[LLM] --> M
    M --> Q{Publish?}
    Q -->|Yes| H[Human Approval]
    H -->|Approve| K[MCP Tool] --> O[Output]
    H -->|Reject| R[Action blocked]
    Q -->|No| D[Draft output]
```

1. **Run.** Trigger supplies the product and version. Context adds a release
   plan. AI Agent drafts the brief while LLM prepares a checklist. Merge waits
   for both and keeps their results under `input.a` and `input.b`.
2. **Review.** When the console says *waiting*, choose **Review**. Check that the
   run is marked **Demo · Simulation only**. Inspect the proposed action for
   `#releases` and the input from both branches. Choose
   **Approve**, then follow **Run** and expand **Post preview** in the execution
   trace. The result is a simulated MCP message, not a live post.
3. **Try the opposite decision.** Choose **Rerun snapshot → Review requests →
   Reject**. The new run needs its own permission. It fails at review, leaving
   the tool and post preview blocked. **Executions** retains both runs.
4. **Skip the action entirely.** Open the workflow, select **Release plan** and
   change `"publish":true` to `"publish":false` in **Inspector → Context content**.
   **Save** and **Run**. The condition now selects **Draft only** without asking
   for approval. Restore `true` and save to repeat the original walkthrough.

To build your own graph, choose **Workflows → New workflow**, create it, then
open it from the list. Add blocks from **Blocks** and drag between ports or
use **Inspector → Add dependency**. Save before running. A rerun uses the
original graph snapshot, not your latest edits.

## How it works

| Workspace | Responsibility |
| --- | --- |
| `apps/web` | React, React Flow and Zustand for the graph editor, approvals, history and costs |
| `apps/api` | NestJS serves the UI, validates graphs and streams persisted events over SSE |
| `apps/worker` | BullMQ worker executes ready branches and resumes from checkpoints |
| `packages/engine` | Graph scheduling, conditions, templates, approval checks and provider adapters |
| `packages/shared` | TypeScript contracts, graph formats and usage aggregation |

PostgreSQL is the source of truth. Redis delivers execution IDs through
BullMQ. Neither database publishes a host port. NestJS serves the UI and
[`GET /api/health`](http://127.0.0.1:43180/api/health) on the same loopback
port. Health runs a PostgreSQL query and Redis PING; a failure returns HTTP 503.
Set `AGENTFLOW_PORT` in your shell to use another free port.

## Optional live integrations

Check the run mode in **Approvals** before deciding. **Live · Real actions possible**
means approval can trigger external calls, change data or incur charges.
The mode comes from the saved run and stays visible in decision history.
Workflow names, block labels and the **Workflow message** are editable text,
not evidence that a run is simulated.

### Agents and AI Providers

Create a named model configuration in **AI Providers → My workspace**. In
**Agents → My workspace**, select
that configuration and enter system instructions. Select an agent or a provider
in the workflow inspector for each AI Agent or LLM block. Save and run in Demo
to simulate the workflow. Inputs and context are available to templates such
as `{{input.topic}}` and `{{context.notes}}`.

Live calls require **both** operator opt-in and explicit consent at launch:

1. If needed, set `AGENTFLOW_OLLAMA_ORIGIN` to a trusted server-reachable
   origin such as `http://ollama:11434`, or `AGENTFLOW_COMPATIBLE_BASE` to a
   trusted HTTPS API base including its version path, e.g. `https://models.example/v1`.
   These settings are disabled when absent. Never put credentials in the URL.
   The cloud destinations for OpenAI Chat Completions, Anthropic Messages and
   Google Gemini are fixed. Redirects are rejected. Requests time out after 60s.
2. Start with `docker compose -f compose.yaml -f compose.live.yaml up --build -d --wait`.
   This gives the worker outbound connectivity. Use the same files to stop it.
3. Enter credentials only in the provider's **API key** field (not needed
   for Ollama). Choose **Run live** and confirm. This sends instructions, input
   and context to the configured models and can incur charges. The regular Demo
   action remains offline. Do not include secrets in workflow data or prompts.

Provider API keys are encrypted with AES-256-GCM. This protection does **not**
extend to workflow content, prompts, outputs or the execution journal.
Use non-sensitive data; preview redaction is not a security boundary.
The encryption key lives in the `credentials` volume outside the database.
Protect and retain this volume
alongside the data volume. Replacing a provider key invalidates pending live
calls using the previous version. Saved executions keep their original mode
and settings; reruns need fresh approval and live consent. Interrupted live
calls with an unknown outcome fail without automatic retry. Check provider
records before manually rerunning. Executions and the editor stream output
from the persisted event journal.

### MCP Tools

Demo simulates MCP blocks offline. For live runs, the operator must set
`AGENTFLOW_MCP_TOOLS` before starting with the live Compose file above.
Example for a trusted private Streamable HTTP server:

```sh
export AGENTFLOW_MCP_TOOLS='[{"id":"notes","name":"add_note","endpoint":"http://notes:8080/mcp","inputSchema":{"type":"object","properties":{"text":{"type":"string","minLength":1}},"required":["text"],"additionalProperties":false}}]'
```

Only list trusted, narrowly scoped tools. The example hostname must resolve
from the worker; Compose does not start a tool server. Use HTTPS outside isolated networks.
Never configure a shell, proxy, unrestricted command runner, credentials or
secret values. The IDs and descriptors are visible in the local workspace.
The schema must exactly match `tools/list` (object schema, JSON Schema draft-07
subset supported by Ajv 6). No command transport or redirects. The worker
initializes a session, verifies discovery and calls the named tool with a
15-second total timeout. JSON and SSE responses with text results are supported.

1. In **MCP Tools → My workspace**, inspect the destination and schema and choose **Connect**.
   This saves the binding locally; discovery happens only during live execution.
   A changed descriptor needs reconnecting.
2. Select the tool in an **MCP Tool** block and supply a JSON object such as
   `{"text":"{{input.topic}}"}`. An entire placeholder preserves the value's
   JSON type. Alternatively, assign tools to an agent in **Agents**. A live
   agent with tools proposes one assigned ID and arguments as JSON. Its block
   returns the tool's text result; proposals cannot grant permission.
3. Use **Run live**. By default every call needs review. Only the operator can
   mark a genuinely read-only tool with `"readOnly":true`. Server annotations
   are ignored. A directly preceding Human Approval covers the exact resolved
   block action; an agent's later proposal requires its own review. Reruns do
   not inherit decisions. Check the external system before manually retrying
   an interrupted action: an unknown outcome is not automatically replayed.

## Usage & Costs

Dashboard and **Usage & Costs** show three separate views of saved history:
**Demo examples** for built-in snapshots, **My Demo** for your simulated
runs and reruns, and **Live** for live runs only. **Demo · Simulated costs**
and Demo token counts are synthetic, use no provider rates and never enter
Live totals. Agent statistics distinguish examples from your own Demo runs
by the saved agent ID, not by display name.

Live model steps are counted when started, not once per stream chunk or
approval. These are attempts, not proof of a charge. An agent's model proposal
counts once; the subsequent MCP operation is not another model call.
Old, interrupted and failed steps without final usage
remain unknown. Partial totals show the known amounts only.

Live token counts come from provider metadata, not text length. OpenAI and
OpenAI-compatible streams request `stream_options.include_usage`. For costs
only an explicit numeric `cost_usd` or `cost` with `currency: "USD"` in usage
metadata is treated as provider-reported. No prices are built in.

In **Settings**, enter input and output USD per million tokens for a provider
configuration. Zero is an explicit rate; clearing both rates disables estimates.
When no USD amount is reported and both counts are available and consistent,
the estimate is `(input tokens × input rate + output tokens × output rate) / 1,000,000`.
This is a simple two-rate estimate, not an invoice. It does not model tiered
pricing, cache discounts or external tool fees. Changing a model clears its
rates. Rates are saved with each new live run, including reruns; changes do
not reprice completed or waiting runs.

## Development and checks

Use Node.js 22.14+ on the 22.x line and npm 10. The [CI workflow](.github/workflows/ci.yml)
runs the following checks. Use a **disposable** Compose project and a free
port: the browser tests create workflows, runs and decisions. They require
fresh volumes with the original graphs and undecided example requests.
Do not point them at your regular workspace.

```sh
npm ci
npm run typecheck
npm run lint
npm run build
npm test
npx playwright install chromium
export COMPOSE_PROJECT_NAME=agentflow-check AGENTFLOW_PORT=43181
docker compose up --build -d --wait --wait-timeout 90
npm run smoke
npm run e2e
docker compose down -v
```

On a clean Linux CI host, use `npx playwright install --with-deps chromium`
to include system libraries. `down -v` **deletes the selected project's data
and credentials**. Use it only for the disposable stack, even after a failure.

Vitest checks the engine and application logic with test doubles. Smoke checks
the built web bundle, API, database, Redis, worker, Demo catalog and history
separation. Playwright exercises
the real local Demo stack in desktop and touch-enabled mobile Chromium
viewports. It creates and saves a parallel graph, checks streaming and merged
results, then approves Release brief and rejects a fresh rerun. It also checks
the Live guard, catalog, example decisions, reruns and cost views. These tests do
not verify external credentials, live provider behavior or real MCP effects.
