# Odyssey ordering

A configurable restaurant ordering backend, and an AI assistant that can inspect it and propose changes for an operator to confirm.

TypeScript, Hono on Cloudflare Workers, PostgreSQL, Drizzle, OpenAPI, Orval, React.

- [Engineering note](docs/engineering-note.md): decisions, tradeoffs, limitations
- [API contract](contracts/openapi.json): generated from the code
- [Agent traces](traces): recorded with a real model

## Run it

You need Node 22 or later, pnpm 10 and Docker.

```sh
pnpm bootstrap   # install, start Postgres on port 5433, migrate, load demo data
pnpm dev         # API on http://localhost:8787, panel on http://localhost:5173
```

`pnpm db:seed` resets the demo data. To use your own Postgres, set `DATABASE_URL` before both commands.

**Restaurant closed?** Opening hours are enforced, so ordering depends on the time. To move the clock, set `CLOCK_OVERRIDE=2026-12-23T18:00:00Z` in `apps/api/.dev.vars` and restart. Both restaurants are open at that time.

### Demo tokens

| Token | Operator | Restaurant |
| --- | --- | --- |
| `demo-ithaki-anna` | Anna | Taverna Ithaki, Athens, open 18:00 to 02:00, accepts orders by hand |
| `demo-ithaki-nikos` | Nikos | Taverna Ithaki, for showing two operators at once |
| `demo-penelope-petra` | Petra | Penelopes Küche, Berlin, daytime hours, auto-accept |

### Environment

Secrets go in `apps/api/.dev.vars`, which git ignores. Everything except chat works without a key.

| Variable | Needed for | Default |
| --- | --- | --- |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Chat and `pnpm agent:demo` | none |
| `AGENT_MODEL` | Choosing another Gemini model | `gemini-3.5-flash-lite` |
| `CLOCK_OVERRIDE` | Starting the clock at a chosen instant | real time |
| `DATABASE_URL` | Another database | the Docker one |
| `TEST_DATABASE_URL` | Another test server; the name must end in `_test` | the Docker server |

Tested with `gemini-3.5-flash-lite` on 23 December 2026: all five `agent:demo` scenarios passed. In the first run, Google refused the fifth scenario's request with a 403; it passed when rerun.

A free key from [Google AI Studio](https://aistudio.google.com/apikey) is enough. To use another provider, change `apps/api/src/agent/model.ts`.

## Test it

```sh
pnpm test            # unit, Postgres and agent tests; no model key needed
pnpm test:worker     # places an order inside the real Workers runtime
pnpm typecheck
pnpm check:contract  # fails if the contract or client is out of date
pnpm agent:demo      # real model, needs a key; writes traces/
                     # add a word to run one scenario: pnpm agent:demo planted
```

Tests need the Docker Postgres running. They create their own databases (`odyssey_test_*`) and never touch the demo data.

## Try the API

The panel covers settings, orders and the assistant. Placing an order goes through the API:

```sh
API=http://localhost:8787/v1
AUTH="authorization: Bearer demo-ithaki-anna"
JSON="content-type: application/json"

# 1. Price a cart. A 422 lists every reason it cannot be ordered.
curl -s $API/quotes -H "$AUTH" -H "$JSON" -d '{
  "customerId": "00000000-0000-4000-8000-000300000001",
  "fulfillmentType": "delivery",
  "items": [{ "menuItemId": "00000000-0000-4000-8000-000200000001", "quantity": 2 }]
}'

# 2. Submit it. Run this twice: the second call returns the same order.
curl -s $API/orders -H "$AUTH" -H "$JSON" -H "idempotency-key: my-first-order" \
  -d '{ "quoteId": "<id from step 1>" }'

# 3. Move it along. allowedActions on the order lists what is valid.
curl -s $API/orders/<order id>/actions -H "$AUTH" -H "$JSON" \
  -d '{ "action": "accept", "expectedVersion": 1 }'

# Change a price, to see quote_changed on an older quote.
curl -s -X PATCH $API/menu-items/00000000-0000-4000-8000-000200000001 -H "$AUTH" -H "$JSON" \
  -d '{ "expectedVersion": 1, "priceCents": 1350 }'
```

## Where things are

```
apps/api/src/db/       Drizzle schema: the source of every persisted shape
apps/api/src/domain/   All business rules. Knows nothing about HTTP or models
apps/api/src/http/     Routes, bearer tokens, error mapping
apps/api/src/agent/    Tools, prompt, the bounded loop
apps/api/test/         unit/, integration/ (Postgres), agent/ (scripted model)
apps/web/              Panel, using the generated client
```
