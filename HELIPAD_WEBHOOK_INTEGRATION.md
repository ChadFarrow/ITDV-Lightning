# Helipad Webhook Integration

This document explains how Helipad records reach the ITDV Lightning site.

## Overview

Helipad posts each payment record that a node receives (and, for BoostBot, each one it forwards) to
`/api/helipad-webhook`. The route keeps only the records for an ITDV feed and stores them in Postgres.
The `/boosts` page (Doerfel-Pad) then shows the boosts as cards and the streams and auto boosts in its
Streams tab.

The webhook does **not** post anything to Nostr, and it needs no Nostr key. Site boost notes are a
separate feature: see "Site Nostr key" below.

## Senders

Two senders post here. The token in the `Authorization` header says which one:

| Variable | Sender | Source in the store |
|---|---|---|
| `HELIPAD_AUTH_TOKEN` | TJ's Helipad: every payment his node receives, albums included | `tj-helipad` |
| `BOOSTBOT_WEBHOOK_TOKEN` | Helipad-to-Nostr-BoostBot: the streams and auto boosts of Chad's Helipad (the ChadF split), forwarded by its `forwardUrl`/`forwardToken` settings | `boostbot` |

An unset token matches nothing. With neither variable set, every POST gets 401.

## API Endpoints

### `POST /api/helipad-webhook`

Receives one Helipad record per request. The body is the record as Helipad sends it (the fields of
`HelipadRecord` in `lib/stream-records.ts`), for example:

```json
{
  "index": 1234,
  "value_msat": 25000,
  "value_msat_total": 100000,
  "action": 2,
  "sender": "Listener name",
  "app": "Fountain",
  "message": "Optional boost message",
  "podcast": "Album or show title",
  "episode": "Track or episode title",
  "time": 1764300000,
  "tlv": "{\"podcast\":\"...\",\"guid\":\"...\"}"
}
```

`value_msat` is required. Helipad's `action` is a number: 1 stream, 2 boost, 4 auto boost.

Responses:

| Status | Body | When |
|---|---|---|
| 200 | `{"success":true,"stored":true,"kind":"…","paymentKey":"…"}` | An ITDV record was stored |
| 200 | `{"success":true,"stored":false,"reason":"not itdv"}` | Another show; answered 200 so the sender does not retry |
| 400 | `{"error":"Invalid JSON payload"}` or `{"error":"Missing required field: value_msat"}` | Bad body |
| 401 | `{"error":"Unauthorized"}` | No token, or a token that matches neither variable |
| 503 | `{"success":false,"error":"store unavailable"}` | The database failed |

A record counts as ITDV when its boostagram names the podcast GUID or an album `feedGuid` from
`public/static-albums.json` (as `guid` or `remote_feed_guid`), else by the exact title
(`lib/itdv-feeds.ts`). The route writes one log line per request (`helipad-webhook source=… action=…
result=…`) and never the body, because records carry listener names and messages.

`GET /api/helipad-webhook` only answers that the endpoint is up.

### `GET /api/helipad-boosts` and `GET /api/streams`

Public reads for the `/boosts` page. `helipad-boosts` returns the newest boosts (`?limit=`, at most
100); `streams` returns one row per listener and episode (`?limit=`, `?offset=`). Both answer 503 when
the store fails, so the page can tell "no rows" from "store down".

`DELETE /api/helipad-boosts` empties the store. It needs an admin session.

## Configuration

### Environment Variables

Add these to your `.env.local` file (placeholders only; never commit a real value):

```bash
# Token that TJ's Helipad sends in the Authorization header
HELIPAD_AUTH_TOKEN=your-tj-helipad-token-here

# Token that Helipad-to-Nostr-BoostBot sends (its forwardToken setting)
BOOSTBOT_WEBHOOK_TOKEN=your-boostbot-token-here

# Postgres store for the records (Vercel Postgres / Neon)
POSTGRES_URL=postgres://...
```

For local tests use the local database in `scripts/local-db.md`. Never point a test at Vercel's
`POSTGRES_URL`: it is the live store.

### Site Nostr key (not used by the webhook)

The site's own boost notes are signed on the server by `/api/nostr/publish`. That route reads the
private key from `SITE_NOSTR_NSEC`, which is **server-only**. The browser only needs the public key,
`NEXT_PUBLIC_SITE_NOSTR_NPUB`.

Never give the private key a `NEXT_PUBLIC_` name. Next inlines every `NEXT_PUBLIC_*` value into the
client bundle at build time, so such a key is published to every visitor. Generate a pair with
`node scripts/generate-nostr-keys.js`; `.env.example` shows both names.

### Helipad Configuration

In Helipad's webhook settings:
- **Webhook URL:** `https://itdv.podtards.com/api/helipad-webhook`
- **Authorization Token:** the value of `HELIPAD_AUTH_TOKEN` (for BoostBot: `BOOSTBOT_WEBHOOK_TOKEN`)

Helipad sends only new records. Older ones come back only from a Helipad CSV export.

## How It Works

1. **Reception:** Helipad (or BoostBot) POSTs a record to `/api/helipad-webhook`.
2. **Authorization:** the token picks the source; an unknown token gets 401.
3. **Filter:** a record for another show is answered 200 with `stored: false` and is not kept.
4. **Payment key:** `lib/stream-records.ts` gives the record a payment key, so the splits of one
   payment (which arrive up to about 90 s apart) count once.
5. **Store:** `lib/helipad-storage.ts` inserts it in Postgres.
6. **Display:** `/boosts` reads `/api/helipad-boosts` and `/api/streams`. A Helipad card that is the
   same boost as a Boostr Bot card is hidden (`lib/boost-dedupe.ts`).

## Testing

Run these against a local database only (they delete rows):

```bash
STREAMS_TEST_DB=1 npx tsx scripts/check-webhook.ts         # tokens, ITDV filter, 503s, log lines
STREAMS_TEST_DB=1 npx tsx scripts/check-streams-store.ts   # the store and the payment keys
node scripts/e2e-boosts-streams.mjs <base-url>             # browser test of both /boosts tabs
```

`npx tsx scripts/check-streams.ts` checks the record kinds, the ITDV filter and the payment keys
with no database.

## Troubleshooting

1. **Every POST gets 401:**
   - Check that `HELIPAD_AUTH_TOKEN` (or `BOOSTBOT_WEBHOOK_TOKEN`) is set in that environment.
   - Check that the sender's token is the same value, with or without `Bearer `.

2. **POSTs get 200 with `stored: false`:**
   - The record is not for an ITDV feed. Check its `guid`/`remote_feed_guid` against
     `public/static-albums.json`.

3. **POSTs get 503, or `/boosts` shows no Helipad cards:**
   - The store failed. Check `POSTGRES_URL` and the `helipad-store … failed` log lines.
   - Production strips `console.*`; the route logs through `lib/server-log.ts`, so its lines reach
     the Vercel runtime logs.
