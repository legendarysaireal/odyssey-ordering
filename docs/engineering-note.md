# Engineering note

## Shape of the solution

All business rules live in `apps/api/src/domain`. HTTP routes and agent tools are thin callers of the same functions, so they cannot disagree. Every domain function takes a context holding the restaurant, the actor, the clock and the database.

`evaluateEligibility` is the clearest example. Quotes, submissions and the assistant's diagnosis all call it, and it returns every blocker instead of the first one.

## Decisions

**Quote, then submit.** Submission runs in one transaction. It locks the quote, then settings, then menu items in id order, and checks everything again. If any price or fee differs, it stores a fresh quote and returns `409 quote_changed`. This includes changes that cancel out in the total, because the customer would still be paying different prices.

**Retries.** `Idempotency-Key` is required and scoped to a restaurant. The same key and body return the original order. A different body returns `409 idempotency_conflict`. Only a created order uses up a key, so a refused attempt can be corrected and sent again. A quote becomes at most one order, whatever the key.

**Opening hours.** The rule is that now plus preparation time must fall inside a window. Windows include the opening minute and exclude the closing minute. Code only converts instants to local time, never the reverse, which avoids the local times that daylight saving repeats or skips.

**Lifecycle.** One transition table defines valid actions. Clients send an action, never a status. The status and its history row are written together.

**Tenant isolation.** The bearer token is the only source of the restaurant. No route or tool accepts a restaurant id. Another restaurant's id gives the same 404 as one that does not exist. Composite foreign keys make the database refuse rows that mix restaurants.

**Money.** Integer cents everywhere. The model passes euro amounts as text such as `"3.50"`, and code converts them.

## Agent boundaries

The assistant has five read tools and two that store a proposal. No tool executes a change. Confirming is a separate HTTP request that takes only the proposal's id, so neither the model nor the request can alter what was shown.

Confirmation runs the same domain function as a manual edit and records the outcome in the same transaction. A second confirmation returns the first outcome.

The model's wording is never trusted. Code writes each turn's outcome and summary, and the panel shows them beside the reply. Stored notes and descriptions reach the model labelled as untrusted text. Even a model that obeys a planted instruction can only store a proposal.

A turn is limited to 8 steps and 60 seconds, and ends when the same call fails twice. Reads are retried once. Proposal tools are not retried.

## Advanced challenge: concurrent updates

Settings, orders and menu items carry a version. Every change states the version it was based on. The row lock makes simultaneous writers queue, and the version check refuses all but the first.

The `409 version_conflict` response includes the current state. For settings and orders it also says what changed since and who changed it. The panel keeps the operator's edits, shows the new values and lets them save again.

**Tradeoff.** Two people editing different settings also conflict. Merging silently could combine values that neither of them saw together, such as a new fee with an old minimum. With a few operators per restaurant, an occasional extra review costs less than a lost update. A confirmed proposal follows the same rule and becomes stale if the state has moved on.

## Assumptions

- Both restaurants use euros. There is no tax, tip or discount.
- Tokens stand for restaurant operators, who also place orders in this demo.
- Delivery needs no address or area check, because the brief defines no such rule.
- Quotes do not expire, because submission checks every rule again.
- An order can be cancelled at any point before completion.
- Any operator of a restaurant can confirm its proposals. The record shows who did.

## Limitations

- Lists return a limited number of recent orders and have no paging.
- A chat turn runs inside one request. If the process dies, the turn shows as interrupted and the operator asks again.
- There is no rate limiting. Tokens are fixed demo values without expiry.
- A real deployment needs a Hyperdrive binding with query caching turned off, because submission must read current settings. Only local use was tested.
- Agent tests prove what the code enforces. How well a model understands a request is checked only by `pnpm agent:demo`.

## Working with a coding agent

<!-- TODO(author): keep only what you directed and checked yourself, in your own words. -->

## Time spent

<!-- TODO(author): your real hours. Started 4:18 PM Central on 23 December 2026. -->
