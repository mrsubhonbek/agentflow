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
