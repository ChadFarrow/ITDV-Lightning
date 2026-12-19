/**
 * Reads the feed of every cached album again, and takes over the payees that changed. Nothing else of
 * the cache changes: no title, cover, date or new song (the admin page's reparse does that).
 *
 *   npx tsx scripts/refresh-payees.ts
 *
 * .github/workflows/refresh-payees.yml runs it every night and commits the result to main. It sends GET
 * requests only. The rules are in lib/payee-refresh.ts. Exit 1: an album or a list kept its old payees
 * because of a problem. In GitHub Actions it exits 0 then, and sets the outputs `albums` (the titles with new payees)
 * and `problems` (how many fail the run: LAST_PROBLEMS is the file with those of the last run).
 */
import { lookup } from 'dns/promises';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { problemsToReport, refreshAlbums, type CachedAlbum } from '../lib/payee-refresh';
import { RSSCache } from '../lib/rss-cache';
import { RSSParser } from '../lib/rss-parser';

const FILES = ['public/static-albums.json', 'public/albums-static-cached.json'];
// The cache holds the address of this feed as PRIVATE_FEED_URL. scripts/reparse-them.ts has it too.
const PUBLIC_URLS: Record<string, string> = {
  'www-doerfelverse-com-feeds-them-xml': 'https://www.doerfelverse.com/feeds/them.xml',
};

async function main() {
  const say = console.log;
  console.log = console.warn = console.error = () => {}; // the parser logs each song

  const { feeds } = JSON.parse(readFileSync('data/feeds.json', 'utf8'));
  const files = FILES.map((path) => {
    const text = readFileSync(path, 'utf8');
    return { path, data: JSON.parse(text), end: text.endsWith('\n') ? '\n' : '' };
  });
  const cached: CachedAlbum[] = files[0].data.albums;
  const { changed, problems } = await refreshAlbums(cached, async ({ feedId, feedUrl }) => {
    const feed = feeds.find((f: { id: string }) => f.id === feedId);
    const url = PUBLIC_URLS[feedId] || feedUrl;
    RSSCache.clear(url); // else it can be the answer of a run before a change of the feed or of the parser
    return await RSSParser.parseAlbumFeed(url, feed?.trackFilter) as CachedAlbum | null;
  }, (host) => lookup(`${host}.`).then(() => true, () => false));

  for (const { path, data, end } of changed.length > 0 ? files : []) {
    data.albums = data.albums.map((old: CachedAlbum) => changed.filter((a) => a.feedId === old.feedId)[0] || old);
    writeFileSync(path, JSON.stringify(data, null, 2) + end);
  }

  const titles = changed.map((album) => album.title).sort().join(', ');
  say(`${cached.length} feeds. New payees: ${titles || 'none'}.`);
  problems.forEach((problem) => say(`The old payees stay. ${problem}`));
  const { GITHUB_OUTPUT, LAST_PROBLEMS } = process.env;
  if (GITHUB_OUTPUT) {
    const lastRun = LAST_PROBLEMS && existsSync(LAST_PROBLEMS) ? readFileSync(LAST_PROBLEMS, 'utf8').split('\n') : [];
    if (LAST_PROBLEMS) writeFileSync(LAST_PROBLEMS, problems.join('\n'));
    const report = problemsToReport(problems, lastRun, new Date()).length;
    say(`${problems.length} problems, ${report} to report.`);
    appendFileSync(GITHUB_OUTPUT, `albums=${titles.replace(/\s+/g, ' ')}\nproblems=${report}\n`);
  } else if (problems.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exit(1);
});
