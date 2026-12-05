// Assertions for the tag list (TAG_CATEGORIES) of the feed validator page, app/feed-validator/page.tsx.
//
//   npx tsx scripts/check-feed-validator.ts
//
// Until 2026-12-05 the list held podcast:payment (no such tag), podcast:episode twice (one row
// called it the "episode type": two React rows had the same key), and item/podcast:guid and
// item/podcast:medium (both tags are channel-only). The source of truth is the formal tag list of
// the Podcasting 2.0 namespace: Podcastindex-org/podcast-namespace docs/1.0.md, pinned below at
// d4036dc, with the "Parent" of each tag from docs/tags/<tag>.md at the same commit.
// TAG_CATEGORIES is not exported (a Next page may not export it), so this reads the source text.
// Offline: no network.

import fs from 'node:fs';
import path from 'node:path';

let bad = 0;
let passed = 0;
const out = (m: string) => process.stdout.write(m + '\n');
const check = (cond: boolean, m: string) => {
  if (cond) { out('ok     ' + m); passed++; } else { out('FAIL   ' + m); bad++; }
};

const SPEC = 'podcast-namespace docs/1.0.md at d4036dc';
// Every tag of docs/1.0.md at d4036dc (31; the deprecated podcast:images is left out).
const SPEC_TAGS = [
  'transcript', 'locked', 'funding', 'chapters', 'soundbite', 'person', 'location', 'season',
  'episode', 'trailer', 'license', 'alternateEnclosure', 'source', 'integrity', 'guid', 'value',
  'valueRecipient', 'medium', 'liveItem', 'contentLink', 'socialInteract', 'block', 'txt',
  'remoteItem', 'podroll', 'updateFrequency', 'podping', 'valueTimeSplit', 'chat', 'publisher', 'image',
];
// The tags that can never be inside an <item>: their only parent is <channel>
// (docs/tags/<tag>.md, "Parent", at d4036dc).
const CHANNEL_ONLY = [
  'locked', 'trailer', 'guid', 'medium', 'liveItem', 'block', 'podroll', 'updateFrequency', 'podping', 'publisher',
];

const file = path.resolve(__dirname, '..', 'app/feed-validator/page.tsx');
const src = fs.readFileSync(file, 'utf8');
const start = src.indexOf('const TAG_CATEGORIES');
const end = src.indexOf('\n];', start);
check(start >= 0 && end > start, 'app/feed-validator/page.tsx has a TAG_CATEGORIES list');
const block = start >= 0 && end > start ? src.slice(start, end) : '';
const tags = Array.from(block.matchAll(/\{ name: '([^']+)', description: '([^']*)'/g)).map((m) => ({ name: m[1], description: m[2] }));
check(tags.length > 50, `the list parses (${tags.length} tag entries)`);

// 1. No name repeats: the page uses the name as the React key and as the selection key.
const counts = new Map<string, number>();
tags.forEach((t) => counts.set(t.name, (counts.get(t.name) || 0) + 1));
const repeats: string[] = [];
counts.forEach((n, name) => { if (n > 1) repeats.push(`${name} x${n}`); });
check(repeats.length === 0,
  `no tag name repeats (${repeats.join(', ') || 'none'}): a repeat gives two React rows one key and one checkbox state`);

// 2. Every podcast: name is a tag of the namespace.
const podcast = tags.filter((t) => /(^|\/)podcast:/.test(t.name));
const local = (name: string) => name.replace(/^item\//, '').replace(/^podcast:/, '');
const unknown = podcast.filter((t) => !SPEC_TAGS.includes(local(t.name))).map((t) => t.name);
check(podcast.length > 0 && unknown.length === 0,
  `every podcast: name (${podcast.length}) is a tag of ${SPEC} (not: ${unknown.join(', ') || 'none'}). ` +
  'Check the spec before you add one; a tag that the spec adds later goes into SPEC_TAGS here with its parent');

// 3. An item/podcast: entry names a tag that can be inside an <item>.
const channelOnly = podcast.filter((t) => t.name.startsWith('item/') && CHANNEL_ONLY.includes(local(t.name))).map((t) => t.name);
check(channelOnly.length === 0,
  `no item/podcast: entry names a channel-only tag (${channelOnly.join(', ') || 'none'}): their only parent is <channel> in ${SPEC}`);

// 4. podcast:episode is the episode number; the episode type is itunes:episodeType.
const episode = podcast.filter((t) => local(t.name) === 'episode');
const typed = episode.filter((t) => /type/i.test(t.description)).map((t) => `${t.name} "${t.description}"`);
check(typed.length === 0,
  `no podcast:episode entry is described as a type (${typed.join(', ') || 'none'}): it is the episode number; the type is itunes:episodeType`);

out(`\npassed: ${passed}  failed: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
