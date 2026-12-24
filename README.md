# AgentFlow

Local, single-user foundation for a visual AI agent platform. Demo mode requires
no keys and makes no external runtime calls. Graph execution is not enabled.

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

PostgreSQL is the source of truth. Its data and generated application password
live in separate project volumes. Redis is for BullMQ delivery only; the worker
connects without consuming jobs. Neither database publishes a host port.
This unauthenticated demo is for local use only.

Stop with `docker compose down` (keeps the data and credentials).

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
