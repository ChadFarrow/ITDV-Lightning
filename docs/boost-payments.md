# Boost payment records: `lib/boostagram.ts`

Read before you edit `lib/payment-recipients.ts`, `lib/boostagram.ts`, `components/BitcoinConnect.tsx`, `lib/boost-runs.ts`, `utils/payment-utils.ts` or `lib/lnurl-service.ts`, add a boostagram field, or add a place that boosts or starts a queue.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Who a boost pays (`lib/payment-recipients.ts`)
Every way to pay takes its list from here: the album page, the home page, Now Playing and the auto boost. Until
2026-12-19 each one had its own copy (eight of them), and they disagreed: the auto boost sent a keysend to
Lightning addresses, Now Playing left those out, and a feed with the block on its channel paid the site alone.

- **The song's block, else the album's** (`recipientsFor`). Each row keeps its `type`, and the type decides how
  it is paid. Never look at the block's `method`: feeds write "lnaddress" above keysend rows and "keysend" above
  addresses. No payable row means `undefined`, never `[]`.
- `albumRecipientsFor` pays what the first song pays. When the album's block is the same split, it takes the
  album's rows: on a Wavlake feed only their `customValue` says "this album" and not "song 1".
- **An auto boost is for a song that was heard to its end** (`isSeekToEnd` in `utils/payment-utils.ts`). When the
  last seek went into the last 10 seconds, that end pays nothing, and a toast says so once. `contexts/AudioContext.tsx`
  hears the `seeking` event of the `<audio>`, so it covers the slider, the keys and the lock screen alike. Only the
  last seek counts, not the seconds that were heard: a seek to 11 seconds before the end still pays. Until
  2026-12-26 each `ended` event paid: with Repeat on, the knob moved about at the end asked for 40 payments in a second.
- **A queue carries the list.** A player track has no album, so each place that starts a queue sets
  `recipients: recipientsFor(track, album)`. A new place must do it too, or its auto boosts lose the album's block.
  A video that plays carries it as well (`VideoTrack`).
- **A boost window names and pays one thing.** The video window of the home page took its title and records from
  the video that plays, and its payees from the last card that was tapped, so a boost of B could pay A's artists.
  Now one state (`boostVideo`) holds the video, and the window reads nothing else. The window of the full player
  followed the song that plays until 2026-12-26: when the song ended while a listener typed, Send paid the artist of
  the next song. Now `SongBoost` holds the song, its payees, its album and the place in it from the tap on "Boost
  Song", and "I looked in my wallet" stays with that song too. Never read `currentTrack`, `currentAlbum` or
  `currentTime` in a boost window. The next window is for the song that plays then.
- **No second source of payees in the full player.** It loaded the album as a fallback for payees and feed GUIDs until
  2026-12-26, but it read a `success` field that no answer of `/api/album/[id]` has, so it never worked. It is gone:
  the window takes `track.recipients`, else `recipientsFor(track)`, as the auto boost does. A test's album had that field,
  and with it the player paid the artist of the album before. **A fixture has the shape of the real answer.**
- **The payees of a block are its direct children** (`recipientElementsOf` in `lib/rss-parser.ts`). The block of a
  show can hold `<podcast:valueTimeSplit>` elements with the payees of each song in it. `getElementsByTagName` took
  those too: 317 rows for a show with 21 payees. No boost paid them, because that feed is one of the two in
  `FIXED_SPLITS`. The next such feed would have split a boost of the show over every song in it.
- **Never skip a payee in the code because its node is offline.** The app did that with one node from September 2025
  to December 2026, and told nobody. A row with no route stops no other row, and the toast names it.
- The promo of "Shuffle All" is in no feed, so its payee is in `lib/promo-track.ts`. Until 2026-12-19 its row had the
  name "The Doerfels" and the node of `steven@getalby.com`. The skip of that node hid the mistake. **Before you remove
  a workaround, follow every place that uses the same value**, also the code, not only the cached feeds.
- The parser's `paymentRecipients` come from the same rules. The cached files of before 2026-12-19 hold them
  without the pairs, so `value.recipients` is read first.
- **`customKey` and `customValue` of a row are one more record on the keysend to that row** (`customRecordOf` in
  `lib/boostagram.ts`), as text for WebLN and as hex for NWC. A shared node (Wavlake 16180339, Alby 696969,
  Fountain 906608) reads there whose sats they are. The app dropped the pair until 2026-12-19. Never put it on
  another row or on an LNURL payment. A key that is no whole number from 65536 up, or is one of
  the app's own records or the keysend preimage (5482373484), or a value over 128 bytes: no record, and the
  payment goes out without it.
- **Nobody to pay: nothing is sent, and the listener reads why** (`whyNobodyIsPaid`). The boost window shows a line
  and no Send that works, the auto boost shows a toast (production removes the console line). Never put a payee in
  the code for such a song: until 2026-12-19 a whole boost went to one node then, and that node had no open channel
  since April 2026. When some payees were paid and others not, the toast names the others.
- **The site fee** (`lib/site-fee.ts`: 2 sats to one Lightning address, Chad, 2026-12-19) goes out after a boost that
  paid somebody, with the wallet of that boost. It is no row of the split: no row in "Show Payment Splits", no
  boostagram, and nobody waits for it. The boost window names it above Send, with the sum ("Send 50 sats" takes 52),
  and the button points at that line for a screen reader. The auto boost has no window: the title of its button, the
  toast when it goes on and the toast after each song have the same words (`siteFeeNote`). A new place that names the
  amount of a boost uses them too. A fee that fails is not told and does not make a boost "may be paid". Never send it
  alone, and do not start it after the listener put the boost away, here or in another tab. Its comment has no name
  and no message of the listener: Helipad lists a paid invoice with its comment. Until 2026-12-19 it was a keysend
  beside the artists' rows, so the toast counted it, and the NWC route that pays row by row left it out.

### Boost payment records (`lib/boostagram.ts`)
The manual boost (`components/BitcoinConnect.tsx`) and the auto boost (`utils/payment-utils.ts`) build
their keysend records here: bLIP-10 JSON in TLV 7629169, the message in 7629171, Sphinx in 133773310.
They kept two copies until 2026-11-16, and the copies drifted. The file header records each field choice
and the reason; read it before you add, rename or drop a field. In short:

- `podcast` is the feed title, which for an ITDV album is the album. `guid` is the feed GUID.
- `remote_feed_guid`/`remote_item_guid` stay on purpose: Helipad names the song from them, and BoostBot
  builds its lnbeats link from `remote_feed_guid`. There is no `feedID`: the old numbers were wrong.
- `value_msat` is the one split's amount; `value_msat_total` is the whole boost.
- An auto boost is action `auto`, in the TLV and in BoostBox (`postToBoostBox(..., 'auto')`).
- WebLN `keysend({ customRecords })` takes **text** values; the wallet encodes them. NWC `pay_keysend`
  takes hex, through `toHexTlvRecords`. The auto boost once put hex into WebLN, so receivers got hex text.
- A Lightning-address split is paid through LNURL-pay. `buildLnurlComment` adds the sender and the
  message, and `fitLnurlComment` in `lib/lnurl-service.ts` fits it to the payee's `commentAllowed` (LUD-12)
  for the payment and the zap request. Missing, 0 or not a positive number means **no comment at all**, not
  "no limit": the code once sent the whole text there, and wavlake@wavlake.com (the 10% row of the Wavlake
  feeds) sends no `commentAllowed`, so a strict service can refuse that row. A cut never goes through a link.
- **The listener hears about each row with no confirmed payment.** `BitcoinConnectPayment` collects them in all
  three payment routes and shows `boostProblemText` (`lib/boost-problems.ts`) in a toast that stays until the
  listener closes it, also when other rows were paid. The component shows it, not the page: until 2026-12-18 the
  album page and Now Playing only wrote to the console, which production removes. So a page's `onError` must not
  show the error again, and its `onSuccess` gets `problem` so that it does not say "sent successfully" beside it.
  The text never says "not paid" by itself: a wallet that did not answer may have paid, and only the reason knows.
- Every LNURL invoice comes from `fetchInvoice` in `lib/lnurl-service.ts`, for WebLN, NWC and the zap. It
  refuses an invoice that is not for exactly the amount asked for, has no amount or cannot be read
  (`invoiceMsats` in `lib/lnurl-invoice.ts`; LUD-06): a payee's server could ask for more, and a wallet with a
  budget pays with no prompt. Never hand a wallet an LNURL invoice from another place.
- Each LNURL request has a time limit (`LNURLService.timeoutMs`, 15 s, body included). That is safe because
  a row with no invoice was not paid. **The wait for the wallet is another case:** a wallet that does not
  answer may still have paid, so a retry could pay twice. WebLN has no limit there, on purpose. NWC has one:
  20 s (15 s for Cashu).
- **After an NWC payment with no answer, `afterPaymentError` in `lib/nwc-service.ts` asks the wallet** with
  `lookup_invoice`, and asks again every 5 s while the payment is `pending` (5 times at most). Settled: the row
  is paid. Failed: the row failed. Anything else: the answer has `unknown: true`, and the message says that it
  may be paid. Never call such a row "not paid", and never send its payment again. A keysend has no invoice, so
  the app sends its own random `preimage` and looks up its hash. A preimage in a lookup does not prove a payment.
- **A boost with no result yet is remembered outside its window** (`lib/boost-runs.ts`, 2026-12-18). Every
  boost window unmounts `BitcoinConnectPayment` when it closes, and the wallet goes on. Before, the next window
  offered a fresh Send beside the running payment, and the listener could pay twice. `boostRuns.start` writes
  the boost down before anything else happens, and gives `null` when that song or album has one already: then
  nothing is sent. Keep these points:
  - Only the page that sent a boost knows that it still runs. A record that another page wrote (before a
    reload, or in another tab) reads "may be paid", never "not paid". So does a boost with no answer after 60 s
    (a WebLN wallet may never answer) and one with a row of `mayBePaid`, also when other rows were paid.
  - Such a boost offers no Send, only "I looked in my wallet". Send comes back after that, and not within 1 s:
    it is in the same place, so a double tap would pay. The same 1 s holds for each change of that button, also
    one by a late result or by another tab (`justSwapped`). A held Enter clicks for longer than that, so the button
    ignores a repeated Enter (not Tab: that would hold the focus there). The record goes away by itself after 24 hours.
  - **A boost that was put away hands no more rows to the wallet** (`maySend`). The NWC fallback route pays row
    after row, and a Lightning address can wait 30 s for its invoice, so rows can still be due when the box shows
    at 60 s. The listener cannot see those in the wallet, and the new boost pays them again. So each route asks
    `mustStillSend` right before it calls the wallet, and once more after the wait for an invoice. A new payment
    call in `handlePayment` does that too. Another tab can put a boost away as well: the record is gone then.
  - It is one boost per song or album, by GUID, else by title. An album boost carries the item GUID of track 1,
    so `boostTargetOf` takes the feed GUID there. Another song can be boosted meanwhile.
  - **A result goes to the windows that show its boost now** (`openWindows`), not to the one that started it.
    The page's `onSuccess` closes whatever window is open and clears its message, so a paid song A closed the
    window of song B. With no window for it, the result is a toast that names the song and stays.
  - The result comes before the Nostr note and BoostBox, which have no time limit: with them first, a paid
    boost would look like one that still runs.
  - The record holds the song, the amount and the time. Never put a message, a sender or a wallet secret in it.
  - A wallet's error that says "timeout" proves nothing (`gaveUp`): the wallet gave up on its own node. WebLN has
    no lookup, so the row may be paid (`fromWebln`). Over NWC it is the same as no answer: the lookup decides.

`npx tsx scripts/check-boost-messages.ts` asserts who a boost pays (also for every cached song), the records, the LNURL comment, the note text and the
publish route (with fake relays and a throwaway key), and `lib/boost-runs.ts`. Run it after you touch any of
these files. `scripts/e2e-boost-runs.mjs` drives the boost windows and the auto boost with a fake
wallet, and compares each payment: payee, sats and records (see its header).
