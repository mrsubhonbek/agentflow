# AgentFlow

Local, single-user visual AI workflows. Demo execution requires no keys and
makes no external runtime calls.

## Run

With Docker and a recent Docker Compose plugin, run from the repository root:

```sh
docker compose up --build -d --wait
```

The first build needs internet access to download images and npm dependencies.
Open [AgentFlow](http://127.0.0.1:43180). NestJS serves the React build and
[`GET /api/health`](http://127.0.0.1:43180/api/health) on the same loopback
port. Health runs a PostgreSQL query and Redis PING; a failure returns HTTP 503.
Set `AGENTFLOW_PORT` in your shell to use another free port.

PostgreSQL is the source of truth. Redis is for BullMQ delivery only.
Neither database publishes a host port. This unauthenticated workspace is for
local use only. Do not expose it to other users or untrusted clients.

Stop with `docker compose down` (keeps the data and credentials).

## Agents and AI Providers

Create a named model configuration in **AI Providers**. In **Agents**, select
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

API keys are encrypted with AES-256-GCM. The encryption key lives in the
`credentials` volume outside the database. Protect and retain this volume
alongside the data volume. Replacing a provider key invalidates pending live
calls using the previous version. Saved executions keep their original mode
and settings; reruns need fresh approval and live consent. Interrupted live
calls with an unknown outcome fail without automatic retry. Check provider
records before manually rerunning. Executions and the editor stream output
from the persisted event journal.

## MCP Tools

Demo simulates MCP blocks offline. For live runs, the operator must set
`AGENTFLOW_MCP_TOOLS` before starting with the live Compose file above.
Example for a trusted private Streamable HTTP server:

```sh
export AGENTFLOW_MCP_TOOLS='[{"id":"notes","name":"add_note","endpoint":"http://notes:8080/mcp","inputSchema":{"type":"object","properties":{"text":{"type":"string","minLength":1}},"required":["text"],"additionalProperties":false}}]'
```

Only list trusted, narrowly scoped tools. Use HTTPS outside isolated networks.
Never configure a shell, proxy, unrestricted command runner, credentials or
secret values. The IDs and descriptors are visible in the local workspace.
The schema must exactly match `tools/list` (object schema, JSON Schema draft-07
subset supported by Ajv 6). No command transport or redirects. The worker
initializes a session, verifies discovery and calls the named tool with a
15-second total timeout. JSON and SSE responses with text results are supported.

1. In **MCP Tools**, inspect the destination and schema and choose **Connect**.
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

The Dashboard, Usage & Costs and Executions use the same saved history.
Live model steps are counted when started, not once per stream chunk or
approval. These are attempts, not proof of a charge. An agent's model proposal
counts once; the subsequent MCP operation is not another model call. Demo is
simulated and excluded. Old, interrupted and failed steps without final usage
remain unknown. Partial totals show the known amounts only.

Token counts come from provider metadata, not text length. OpenAI and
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

## Check

Use Node.js 22.14+ on the 22.x line and npm 10. Run the smoke check with the
stack running, using the same Compose project and port environment as above.

```sh
npm ci
npm run typecheck
npm run lint
npm run build
npm test
npm run smoke
```

The npm workspaces are `apps/web`, `apps/api`, `apps/worker`, `packages/shared`
(contracts) and `packages/engine` (Demo runtime policy).
