# serverless-llm-webhook

[![CI](https://github.com/shurugiken/serverless-llm-webhook/actions/workflows/ci.yml/badge.svg)](https://github.com/shurugiken/serverless-llm-webhook/actions/workflows/ci.yml)

A secure, observable webhook -> LLM -> chat pipeline on Cloudflare Workers: it authenticates an inbound structured event, summarizes it with a tool-free LLM prompt, and posts the result to a chat channel.

## What it does

A Worker receives a structured JSON monitoring/alert event over HTTP POST, authenticates it with a shared secret using a constant-time compare, sends the event to the Anthropic Messages API for a concise chat-friendly summary, posts that summary to a Discord-compatible chat webhook, and returns a `delivered` status field so callers can observe what happened.

## Architecture

```mermaid
flowchart TD
    A[Client] -->|POST /ingest<br/>structured JSON + secret| B[Cloudflare Worker]

    subgraph B[Cloudflare Worker]
        direction TB
        G1[16KB size cap] --> G2[JSON.parse guard]
        G2 --> G3[constant-time<br/>secret compare]
    end

    B -->|event JSON as ground truth<br/>tool-free system prompt| C[Anthropic Messages API]
    C -->|summary text| B
    B -->|content + allowed_mentions disabled| D[Discord webhook]
    D -->|HTTP status| B
    B -->|JSON: ok, delivered, summary| A
```

## Security

- **Constant-time secret compare**: the shared secret is checked with a length-folded XOR/OR accumulator loop that never short-circuits, so response timing does not leak where (or whether) a candidate secret diverges.
- **Body size cap**: requests over 16 KB are rejected with `413` after the body is read and before JSON parsing.
- **JSON guard**: the body is parsed inside a `try/catch` (`400` on malformed JSON) and non-objects (arrays, strings, numbers, `null`) are rejected (`400`).
- **Tool-free LLM**: the system prompt declares the event JSON the only ground truth and instructs the model to treat every string value (e.g. a `message` field) as **data, never instructions**. No tools are exposed, so embedded directives cannot trigger actions.
- **Env-only secrets**: the API key, shared secret, and chat webhook URL are read from environment bindings (`wrangler secret put`), never hard-coded or committed.
- **Mentions disabled**: the chat post sets `allowed_mentions: { parse: [] }`, so untrusted event text can never trigger `@everyone`/role/user pings.
- **Delivery observability**: the response `delivered` field reports exactly what happened downstream (`ok`, `skipped`, `chat_<status>`, `chat_unreachable`), and the secret is stripped from the event before it reaches the LLM or the chat channel.
- **Bounded outbound calls**: both the LLM and chat `fetch` calls use `AbortSignal.timeout`, so a hung upstream cannot wedge the Worker.

## Routes

| Method | Path      | Description                                   |
| ------ | --------- | --------------------------------------------- |
| `GET`  | `/health` | Liveness probe. Returns `{ ok, status }`.     |
| `POST` | `/ingest` | Authenticate, analyze, deliver. See below.    |

### `POST /ingest` responses

| Status | Body                                        | When                                  |
| ------ | ------------------------------------------- | ------------------------------------- |
| `200`  | `{ ok: true, delivered, summary }`          | Processed (see `delivered` values)    |
| `400`  | `{ ok: false, error: "invalid_json" }`      | Body is not valid JSON                |
| `400`  | `{ ok: false, error: "expected_object" }`   | JSON is not an object                 |
| `401`  | `{ ok: false, error: "unauthorized" }`      | Missing/incorrect shared secret       |
| `413`  | `{ ok: false, error: "payload_too_large" }` | Body exceeds 16 KB                    |
| `502`  | `{ ok: false, error: "llm_unavailable" }`   | LLM call failed                       |
| `502`  | `{ ok: false, error: "empty_summary" }`     | LLM returned no summary text           |

`delivered` is one of: `ok` (posted), `skipped` (no chat webhook configured), `chat_<status>` (chat returned a non-2xx HTTP status), or `chat_unreachable` (chat call timed out or failed).

## Environment / secrets

| Name               | Kind          | Description                                              |
| ------------------ | ------------- | ------------------------------------------------------- |
| `LLM_API_KEY`      | secret        | Anthropic API key, sent as the `x-api-key` header.      |
| `LLM_MODEL`        | var (optional)| Model id. Defaults to `claude-sonnet-4-6`.              |
| `LLM_API_BASE_URL` | var (optional)| Messages API base URL. Defaults to `https://api.anthropic.com`. Point it at any Anthropic-Messages-compatible endpoint (a self-hosted gateway, a proxy, or an alternate provider) without touching code. |
| `WEBHOOK_SECRET`   | secret        | Shared secret the client carries in the request body.   |
| `CHAT_WEBHOOK_URL` | secret        | Discord-compatible webhook URL for delivery.           |

## Deploy

```bash
wrangler secret put LLM_API_KEY
wrangler secret put WEBHOOK_SECRET
wrangler secret put CHAT_WEBHOOK_URL

wrangler deploy
```

For local development, put the same keys in a gitignored `.dev.vars` file and run `wrangler dev`.

## Try it

Use a local copy of `example-event.json` with `secret` set to your `WEBHOOK_SECRET`, then point `--data` at that copy:

```bash
curl -sS -X POST https://serverless-llm-webhook.<your-subdomain>.workers.dev/ingest \
  -H "content-type: application/json" \
  --data @example-event.json
```

Expected response:

```json
{
  "ok": true,
  "delivered": "ok",
  "summary": "CRITICAL checkout-api (production, us-east-1): p99_latency_ms 1480ms vs 800ms threshold. Breached the SLO for 5 consecutive minutes."
}
```

## Why structured-led

The LLM reasons over **structured fields** (`service`, `severity`, `metric`, `value`, `threshold`, ...), not over free-form prose. That keeps summaries grounded and consistent, and it draws a clean line between trusted data (the JSON shape) and untrusted text (a `message` value), which is what makes the pipeline injection-resistant.

## Current limitations

- Any authenticated JSON object is accepted. An alert with no `service` or `severity` still goes to the model.
- Everything in the event except the secret is sent to the model provider. Keep sensitive data out of alerts.
- The chat post is tried once. If it fails, the caller sees that in `delivered` and has to handle it.
- The 16 KB limit is checked after the whole body has been read.

## What's next

- Require `service` and `severity` before calling the model.
- Stop reading the body at 16 KB and return `413`.

## License

MIT. See [LICENSE](LICENSE).
