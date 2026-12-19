/**
 * BoostBox integration service
 * Stores boost metadata on a BoostBox instance (tardbox.com), after the payment.
 *
 * The browser sends the fields to this site's own route, POST /api/boostbox, which
 * stores the record with the server-only BOOSTBOX_API_KEY and sets app_name and
 * timestamp itself. The browser never holds a BoostBox key: until 2026-12-05 it sent
 * NEXT_PUBLIC_BOOSTBOX_API_KEY, so the key was in the public bundle. When the server
 * has no key the route answers 503, and this answers null. It also answers null when the
 * route stores nothing because this is not the live site (200, `skipped`).
 */

import { feedTitleOf, senderNameOf, type BoostAction, type BoostMetadata } from '@/lib/boostagram';

const BOOSTBOX_ROUTE = '/api/boostbox';

export async function postToBoostBox(
  amount: number,
  boostMetadata: BoostMetadata,
  // The same action as the keysend's TLV: an auto boost is "auto" in both.
  action: BoostAction = 'boost'
): Promise<{ id: string; url: string; desc: string } | null> {
  const valueMsat = amount * 1000;

  const body = {
    action,
    split: 1.0,
    value_msat: valueMsat,
    value_msat_total: valueMsat,
    message: boostMetadata.message || undefined,
    sender_name: senderNameOf(boostMetadata),
    feed_guid: boostMetadata.podcastFeedGuid || undefined,
    // The feed title, as in the TLV `podcast`: the album, not the artist.
    feed_title: feedTitleOf(boostMetadata),
    item_guid: boostMetadata.itemGuid || undefined,
    item_title: boostMetadata.title || undefined,
    publisher_guid: boostMetadata.publisherGuid || undefined,
  };

  try {
    const response = await fetch(BOOSTBOX_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (response.status === 201) {
      const data = await response.json();
      console.log('✅ BoostBox post successful:', data);
      return data;
    }

    if (response.status === 200) return null;

    console.warn(`⚠️ BoostBox post failed with status ${response.status}`);
    return null;
  } catch (error) {
    console.warn('⚠️ BoostBox post failed:', error);
    return null;
  }
}
