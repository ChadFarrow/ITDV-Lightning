# Helipad Webhook Configuration Example

The full description of the webhook is in `HELIPAD_WEBHOOK_INTEGRATION.md`.

## Environment Variables Setup

Create or update your `.env.local` file with these variables (placeholders only; never commit a
real value):

```bash
# Token that TJ's Helipad sends in the Authorization header
HELIPAD_AUTH_TOKEN=your-tj-helipad-token-here

# Token that Helipad-to-Nostr-BoostBot sends (its forwardToken setting)
BOOSTBOT_WEBHOOK_TOKEN=your-boostbot-token-here
```

The webhook needs no Nostr key. The site's boost notes are signed on the server by
`/api/nostr/publish` with the server-only `SITE_NOSTR_NSEC`; the browser gets only
`NEXT_PUBLIC_SITE_NOSTR_NPUB`. Never give a private key a `NEXT_PUBLIC_` name: Next inlines every
`NEXT_PUBLIC_*` value into the client bundle, so the key would be published to every visitor. See
`.env.example`.

## Authorization Token Usage

### Supported Formats:
- `Authorization: Bearer your-token-here`
- `Authorization: your-token-here`

### Security Features:
- Constant-time comparison (prevents timing attacks); both tokens are always compared, so the time
  taken does not say which one was close
- Supports both Bearer and direct token formats
- **Required:** an unset token matches nothing, so with neither variable set every POST gets 401
- Returns 401 Unauthorized for a missing or wrong token

### Testing with curl:

Send test requests to a local dev server only. A request to production with a real token stores a
real row.

```bash
# With Bearer token
curl -X POST http://localhost:3000/api/helipad-webhook \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-token-here" \
  -d '{"value_msat":1000,"action":2,"podcast":"Not an ITDV show"}'

# With direct token
curl -X POST http://localhost:3000/api/helipad-webhook \
  -H "Content-Type: application/json" \
  -H "Authorization: your-token-here" \
  -d '{"value_msat":1000,"action":2,"podcast":"Not an ITDV show"}'
```

A record for another show answers 200 with `"stored":false`, so these requests write nothing.
`STREAMS_TEST_DB=1 npx tsx scripts/check-webhook.ts` tests the tokens against a local database.

### Helipad Configuration:
In your Helipad webhook settings:
- **Webhook URL:** `https://itdv.podtards.com/api/helipad-webhook`
- **Authorization Token:** the value of `HELIPAD_AUTH_TOKEN`
