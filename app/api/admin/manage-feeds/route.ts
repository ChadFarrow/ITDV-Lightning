import { NextRequest, NextResponse } from 'next/server';
import { FeedManager, FeedsData, Feed } from '@/lib/feed-manager';
import { RSSParser } from '@/lib/rss-parser';
import { isAuthenticatedRequest } from '@/lib/admin-auth';
import { commitFiles, isGitHubConfigured } from '@/lib/github';
import { checkFeedOnPodcastIndex } from '@/lib/podcast-index';
import { buildAlbumIndex } from '@/lib/album-index';
import { resolveOriginalRelease } from '@/lib/album-date';
import { hostInDns, withGoodPayees, type CachedAlbum } from '@/lib/payee-refresh';
import fs from 'fs';
import path from 'path';

// Check if we're running on Vercel (read-only filesystem)
// VERCEL can be '1' or 'true', also check for VERCEL_URL as a fallback
const IS_VERCEL = !!(process.env.VERCEL || process.env.VERCEL_URL);

// Helper function to verify authentication

// File paths for data files
const FEEDS_PATH = 'data/feeds.json';
const STATIC_ALBUMS_PATH = 'public/static-albums.json';
const CACHED_ALBUMS_PATH = 'public/albums-static-cached.json';
const ALBUM_INDEX_PATH = 'public/album-index.json';

// Helper to read JSON files safely
function readJsonFile<T>(relativePath: string, defaultValue: T): T {
  try {
    const fullPath = path.join(process.cwd(), relativePath);
    if (fs.existsSync(fullPath)) {
      return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    }
  } catch (error) {
    console.error(`Failed to read ${relativePath}:`, error);
  }
  return defaultValue;
}

// Data file paths that should have private URLs redacted in GitHub commits
const DATA_FILE_PATHS = [FEEDS_PATH, STATIC_ALBUMS_PATH, CACHED_ALBUMS_PATH, ALBUM_INDEX_PATH];

// Redact private feed URLs from file contents before committing to GitHub
function redactPrivateUrls(files: { path: string; content: string }[], privateUrls: Set<string>): { path: string; content: string }[] {
  if (privateUrls.size === 0) return files;

  return files.map(file => {
    if (!DATA_FILE_PATHS.includes(file.path)) return file;

    let content = file.content;
    Array.from(privateUrls).forEach(url => {
      content = content.split(url).join('PRIVATE_FEED_URL');
    });
    return { path: file.path, content };
  });
}

// Collect private feed URLs from feeds.json data
function collectPrivateUrls(feedsData: FeedsData): Set<string> {
  const privateUrls = new Set<string>();
  for (const feed of feedsData.feeds) {
    if (feed.isPrivate) {
      privateUrls.add(feed.originalUrl);
    }
  }
  return privateUrls;
}

// Helper to write files - uses GitHub on Vercel, filesystem locally
async function writeFiles(files: { path: string; content: string }[], commitMessage: string, privateUrls?: Set<string>): Promise<{ success: boolean; error?: string; deployed?: boolean }> {
  console.log(`writeFiles called - IS_VERCEL: ${IS_VERCEL}, VERCEL env: ${process.env.VERCEL}, VERCEL_URL: ${process.env.VERCEL_URL}`);

  if (IS_VERCEL) {
    // On Vercel: commit to GitHub, which triggers auto-deploy
    console.log('Using GitHub commit method for Vercel');
    if (!isGitHubConfigured()) {
      return { success: false, error: 'GITHUB_TOKEN not configured on Vercel' };
    }
    // Redact private feed URLs before committing to GitHub
    const filesToCommit = privateUrls ? redactPrivateUrls(files, privateUrls) : files;
    if (privateUrls && privateUrls.size > 0) {
      console.log(`🔒 Redacted ${privateUrls.size} private feed URL(s) from GitHub commit`);
    }
    const result = await commitFiles(filesToCommit, commitMessage);
    if (result.success) {
      return { success: true, deployed: true };
    }
    return { success: false, error: result.error };
  } else {
    console.log('Using filesystem write method for local development');
    // Local development: write directly to filesystem (keep real URLs)
    try {
      for (const file of files) {
        const fullPath = path.join(process.cwd(), file.path);
        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(fullPath, file.content);
        console.log(`✅ Wrote ${file.path}`);
      }
      return { success: true, deployed: false };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }
}

// Puts the album in the album files of `files`, the files to write after all feeds of the request. Returns what the
// person must look at: a list of payees that is wrong in the feed does not replace the old one (lib/payee-refresh.ts).
async function putAlbumInFiles(album: any, feedUrl: string, feedId: string, files: { path: string; content: string }[]): Promise<string[]> {
  // An album of this request is in `files`, and not on the disk yet
  const read = <T>(path: string, defaultValue: T): T => {
    const file = files.find(f => f.path === path);
    return file ? JSON.parse(file.content) : readJsonFile<T>(path, defaultValue);
  };
  const write = (path: string, data: any) => {
    const file = { path, content: JSON.stringify(data, null, 2) };
    const index = files.findIndex(f => f.path === path);
    if (index >= 0) files[index] = file;
    else files.push(file);
  };
  // The cache holds a private feed with no address, so its id counts too
  const isThisAlbum = (a: any) => a.feedUrl === feedUrl || a.feedId === feedId;
  const staticData = read<any>(STATIC_ALBUMS_PATH, { albums: [], count: 0 });
  const old: CachedAlbum | undefined = staticData.albums?.find(isThisAlbum);
  const { album: checked, notes } = await withGoodPayees(old, album as CachedAlbum, hostInDns);

  // A curated originalReleaseYear in feeds.json beats the date mined from the
  // description, so hand-corrected years survive an admin re-parse.
  const feedsForOverride = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
  const overrideEntry = feedsForOverride.feeds?.find(f => f.id === feedId);

  // Prepare album with feed metadata
  const albumWithMeta = {
    ...checked,
    feedId,
    feedUrl,
    originalRelease: resolveOriginalRelease(album.originalRelease, overrideEntry?.originalReleaseYear),
    lastUpdated: new Date().toISOString()
  };

  // Update static-albums.json
  const existingStaticIndex = staticData.albums?.findIndex(isThisAlbum);
  if (existingStaticIndex >= 0) {
    staticData.albums[existingStaticIndex] = albumWithMeta;
  } else {
    staticData.albums = staticData.albums || [];
    staticData.albums.push(albumWithMeta);
  }
  staticData.count = staticData.albums.length;
  staticData.timestamp = new Date().toISOString();
  write(STATIC_ALBUMS_PATH, staticData);

  // Update albums-static-cached.json
  const cachedData = read<any>(CACHED_ALBUMS_PATH, { albums: [], count: 0 });
  const existingCachedIndex = cachedData.albums?.findIndex(isThisAlbum);
  if (existingCachedIndex >= 0) {
    cachedData.albums[existingCachedIndex] = albumWithMeta;
  } else {
    cachedData.albums = cachedData.albums || [];
    cachedData.albums.push(albumWithMeta);
  }
  cachedData.count = cachedData.albums.length;
  cachedData.timestamp = new Date().toISOString();
  write(CACHED_ALBUMS_PATH, cachedData);

  // Rebuild album index
  write(ALBUM_INDEX_PATH, buildAlbumIndex(staticData.albums));

  return notes;
}

// Helper function to prepare feeds.json update for adding a feed
function prepareFeedsFileForAdd(feed: Omit<Feed, 'addedAt' | 'lastUpdated'>): { path: string; content: string } {
  const feedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
  const newFeed: Feed = {
    ...feed,
    addedAt: new Date().toISOString(),
    lastUpdated: new Date().toISOString()
  };
  feedsData.feeds.push(newFeed);
  feedsData.lastUpdated = new Date().toISOString();
  return { path: FEEDS_PATH, content: JSON.stringify(feedsData, null, 2) };
}

// Helper function to prepare feeds.json update for updating a feed
function prepareFeedsFileForUpdate(id: string, updates: Partial<Feed>): { path: string; content: string } {
  const feedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
  const feedIndex = feedsData.feeds.findIndex(feed => feed.id === id);
  if (feedIndex !== -1) {
    feedsData.feeds[feedIndex] = {
      ...feedsData.feeds[feedIndex],
      ...updates,
      lastUpdated: new Date().toISOString()
    };
  }
  feedsData.lastUpdated = new Date().toISOString();
  return { path: FEEDS_PATH, content: JSON.stringify(feedsData, null, 2) };
}

// Helper function to prepare files for removing an album
function prepareAlbumFilesForRemove(feedId: string): { path: string; content: string }[] {
  const files: { path: string; content: string }[] = [];

  // Update static-albums.json
  const staticData = readJsonFile<any>(STATIC_ALBUMS_PATH, { albums: [], count: 0 });
  staticData.albums = staticData.albums?.filter((a: any) => a.feedId !== feedId) || [];
  staticData.count = staticData.albums.length;
  staticData.timestamp = new Date().toISOString();
  files.push({ path: STATIC_ALBUMS_PATH, content: JSON.stringify(staticData, null, 2) });

  // Update albums-static-cached.json
  const cachedData = readJsonFile<any>(CACHED_ALBUMS_PATH, { albums: [], count: 0 });
  cachedData.albums = cachedData.albums?.filter((a: any) => a.feedId !== feedId) || [];
  cachedData.count = cachedData.albums.length;
  cachedData.timestamp = new Date().toISOString();
  files.push({ path: CACHED_ALBUMS_PATH, content: JSON.stringify(cachedData, null, 2) });

  // Rebuild album index
  const indexData = buildAlbumIndex(staticData.albums);
  files.push({ path: ALBUM_INDEX_PATH, content: JSON.stringify(indexData, null, 2) });

  return files;
}

// Helper function to prepare feeds.json for removing a feed
function prepareFeedsFileForRemove(id: string): { path: string; content: string } {
  const feedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
  feedsData.feeds = feedsData.feeds.filter(feed => feed.id !== id);
  feedsData.lastUpdated = new Date().toISOString();
  return { path: FEEDS_PATH, content: JSON.stringify(feedsData, null, 2) };
}

// Helper function to generate ID from URL
function generateIdFromUrl(url: string): string {
  return url
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]/gi, '-')
    .toLowerCase();
}

// The id of the feed with this address. Most feeds have an id that generateIdFromUrl does not make, and
// data/feeds.json can hold an address twice: the cached album says which entry is the one in use.
function feedIdOf(feedUrl: string, feeds: Feed[]): string {
  const generated = generateIdFromUrl(feedUrl);
  const { albums } = readJsonFile<any>(STATIC_ALBUMS_PATH, { albums: [] });
  const cachedId = albums.find((a: any) => a.feedUrl === feedUrl)?.feedId;
  const known = feeds.find(f => f.id === cachedId) || feeds.find(f => f.id === generated) || feeds.find(f => f.originalUrl === feedUrl);
  return known?.id || generated;
}

// POST - Add new feed(s)
export async function POST(request: NextRequest) {
  if (!(await isAuthenticatedRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { url, urls, priority = 'extended', status = 'active', trackFilter } = body;

    // Handle single URL or multiple URLs
    const feedUrls = urls || [url];
    if (!feedUrls || feedUrls.length === 0) {
      return NextResponse.json({ error: 'No URL provided' }, { status: 400 });
    }

    const addedFeeds = [];
    const errors = [];
    const notes: string[] = [];
    const { feeds: knownFeeds } = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
    const allFilesToWrite: { path: string; content: string }[] = [];
    const feedsToAdd: Omit<Feed, 'addedAt' | 'lastUpdated'>[] = [];

    for (const feedUrl of feedUrls) {
      try {
        // Validate URL
        new URL(feedUrl);

        const id = feedIdOf(feedUrl, knownFeeds);
        if ([...knownFeeds, ...feedsToAdd].some(f => f.id === id)) {
          throw new Error('This feed is here already. Press "Reparse Feeds" to read it again');
        }

        // Parse feed to get full album data (apply trackFilter from request if present)
        const album = await RSSParser.parseAlbumFeed(feedUrl, trackFilter);
        if (!album) {
          throw new Error('Failed to parse feed');
        }

        // Check if feed is indexed on Podcast Index
        const piResult = await checkFeedOnPodcastIndex(feedUrl);
        const isPrivate = !piResult.found;
        if (isPrivate) {
          console.log(`🔒 Feed not found on Podcast Index, marking as private: ${feedUrl}`);
        }

        // Prepare feed data
        feedsToAdd.push({
          id,
          originalUrl: feedUrl,
          type: 'album',
          title: album.title,
          priority,
          status,
          ...(trackFilter && { trackFilter }),
          ...(isPrivate && { isPrivate: true }),
        });

        notes.push(...await putAlbumInFiles(album, feedUrl, id, allFilesToWrite));

        addedFeeds.push({ id, url: feedUrl, title: album.title });
      } catch (error) {
        errors.push({ url: feedUrl, error: String(error) });
      }
    }

    // Prepare feeds.json with all new feeds
    if (feedsToAdd.length > 0) {
      const feedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
      for (const feed of feedsToAdd) {
        feedsData.feeds.push({
          ...feed,
          addedAt: new Date().toISOString(),
          lastUpdated: new Date().toISOString()
        });
      }
      feedsData.lastUpdated = new Date().toISOString();
      allFilesToWrite.push({ path: FEEDS_PATH, content: JSON.stringify(feedsData, null, 2) });
    }

    // Write all files (locally or via GitHub)
    if (allFilesToWrite.length > 0) {
      // Collect all private URLs (existing + newly added) for redaction
      const currentFeedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
      const privateUrls = collectPrivateUrls(currentFeedsData);
      for (const feed of feedsToAdd) {
        if (feed.isPrivate) privateUrls.add(feed.originalUrl);
      }

      const titles = addedFeeds.map(f => f.title).join(', ');
      const writeResult = await writeFiles(allFilesToWrite, `Add feed(s): ${titles}`, privateUrls);
      if (!writeResult.success) {
        return NextResponse.json(
          { error: `Failed to write files: ${writeResult.error}` },
          { status: 500 }
        );
      }

      // Clear FeedManager cache since we modified feeds.json
      FeedManager['feedsData'] = null;

      return NextResponse.json({
        success: true,
        added: addedFeeds,
        errors: errors.length > 0 ? errors : undefined,
        notes,
        deployed: writeResult.deployed,
        message: writeResult.deployed ? 'Changes committed to GitHub. Site will redeploy automatically.' : undefined,
      });
    }

    return NextResponse.json({
      success: true,
      added: addedFeeds,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    console.error('Error adding feed:', error);
    return NextResponse.json(
      { error: 'Failed to add feed: ' + String(error) },
      { status: 500 }
    );
  }
}

// GET - List all feeds
export async function GET(request: NextRequest) {
  if (!(await isAuthenticatedRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const feedsData = FeedManager.loadFeeds();
    return NextResponse.json({ feeds: feedsData.feeds });
  } catch (error) {
    return NextResponse.json(
      { error: 'Failed to load feeds' },
      { status: 500 }
    );
  }
}

// PUT - Reparse existing feed(s)
export async function PUT(request: NextRequest) {
  if (!(await isAuthenticatedRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { url, urls } = body;

    console.log('PUT /api/admin/manage-feeds - body:', JSON.stringify(body));

    // Handle single URL or multiple URLs
    const feedUrls = urls || (url ? [url] : []);
    console.log('PUT /api/admin/manage-feeds - feedUrls:', feedUrls);

    if (!feedUrls || feedUrls.length === 0) {
      return NextResponse.json({ error: 'No URL provided' }, { status: 400 });
    }

    const reparsedFeeds = [];
    const errors = [];
    const notes: string[] = [];
    const reparsedPrivateUrls: string[] = [];
    const allFilesToWrite: { path: string; content: string }[] = [];

    // Load current feeds.json for updates
    const feedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });

    for (const feedUrl of feedUrls) {
      console.log(`PUT /api/admin/manage-feeds - processing: "${feedUrl}"`);
      try {
        // Validate URL
        new URL(feedUrl);

        const id = feedIdOf(feedUrl, feedsData.feeds);

        // Look up existing feed config so we can apply its trackFilter on reparse
        const existingFeedIndex = feedsData.feeds.findIndex(f => f.id === id);
        const existingTrackFilter = existingFeedIndex >= 0
          ? feedsData.feeds[existingFeedIndex].trackFilter
          : undefined;

        // Re-parse feed to get updated album data
        const album = await RSSParser.parseAlbumFeed(feedUrl, existingTrackFilter);
        if (!album) {
          throw new Error('Failed to parse feed');
        }

        if (existingFeedIndex >= 0) {
          // data/feeds.json on the live site does not have the address of a private feed
          if (feedsData.feeds[existingFeedIndex].isPrivate) reparsedPrivateUrls.push(feedUrl);
          // Update existing feed's lastUpdated timestamp and title
          // Preserve existing isPrivate flag
          feedsData.feeds[existingFeedIndex] = {
            ...feedsData.feeds[existingFeedIndex],
            title: album.title,
            lastUpdated: new Date().toISOString()
          };
        } else {
          // New feed being added via reparse — check if it's private
          const piResult = await checkFeedOnPodcastIndex(feedUrl);
          const isPrivate = !piResult.found;
          if (isPrivate) {
            console.log(`🔒 Feed not found on Podcast Index, marking as private: ${feedUrl}`);
          }

          // Add new feed to feeds.json so it shows in Current Feeds
          feedsData.feeds.push({
            id,
            originalUrl: feedUrl,
            type: 'album',
            title: album.title,
            priority: 'extended',
            status: 'active',
            ...(isPrivate && { isPrivate: true }),
            addedAt: new Date().toISOString(),
            lastUpdated: new Date().toISOString()
          });
        }

        notes.push(...await putAlbumInFiles(album, feedUrl, id, allFilesToWrite));

        reparsedFeeds.push({ id, url: feedUrl, title: album.title });
      } catch (error) {
        errors.push({ url: feedUrl, error: String(error) });
      }
    }

    // Add feeds.json to files to write
    feedsData.lastUpdated = new Date().toISOString();
    allFilesToWrite.push({ path: FEEDS_PATH, content: JSON.stringify(feedsData, null, 2) });

    // Write all files (locally or via GitHub)
    if (allFilesToWrite.length > 0) {
      // Collect private URLs for redaction in GitHub commits
      const privateUrls = collectPrivateUrls(feedsData);
      reparsedPrivateUrls.forEach(url => privateUrls.add(url));

      const titles = reparsedFeeds.map(f => f.title).join(', ');
      const writeResult = await writeFiles(allFilesToWrite, `Update static data with reparsed ${titles.length > 50 ? titles.substring(0, 50) + '...' : titles} feed`, privateUrls);
      if (!writeResult.success) {
        return NextResponse.json(
          { error: `Failed to write files: ${writeResult.error}` },
          { status: 500 }
        );
      }

      // Clear FeedManager cache since we modified feeds.json
      FeedManager['feedsData'] = null;

      return NextResponse.json({
        success: true,
        reparsed: reparsedFeeds,
        errors: errors.length > 0 ? errors : undefined,
        notes,
        deployed: writeResult.deployed,
        message: writeResult.deployed ? 'Changes committed to GitHub. Site will redeploy automatically.' : undefined,
      });
    }

    return NextResponse.json({
      success: true,
      reparsed: reparsedFeeds,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    console.error('Error reparsing feed:', error);
    return NextResponse.json(
      { error: 'Failed to reparse feed: ' + String(error) },
      { status: 500 }
    );
  }
}

// DELETE - Remove feed
export async function DELETE(request: NextRequest) {
  if (!(await isAuthenticatedRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { id } = await request.json();
    if (!id) {
      return NextResponse.json({ error: 'No ID provided' }, { status: 400 });
    }

    // Prepare all files for removal
    const allFilesToWrite: { path: string; content: string }[] = [];

    // Prepare feeds.json without this feed
    const feedsFile = prepareFeedsFileForRemove(id);
    allFilesToWrite.push(feedsFile);

    // Prepare album files without this feed
    const albumFiles = prepareAlbumFilesForRemove(id);
    allFilesToWrite.push(...albumFiles);

    // Collect private URLs for redaction (from remaining feeds after removal)
    const remainingFeedsData = readJsonFile<FeedsData>(FEEDS_PATH, { feeds: [], lastUpdated: '', version: 1 });
    const privateUrls = collectPrivateUrls(remainingFeedsData);

    // Write all files
    const writeResult = await writeFiles(allFilesToWrite, `Remove feed: ${id}`, privateUrls);
    if (!writeResult.success) {
      return NextResponse.json(
        { error: `Failed to write files: ${writeResult.error}` },
        { status: 500 }
      );
    }

    // Clear FeedManager cache since we modified feeds.json
    FeedManager['feedsData'] = null;

    return NextResponse.json({
      success: true,
      deployed: writeResult.deployed,
      message: writeResult.deployed ? 'Changes committed to GitHub. Site will redeploy automatically.' : undefined,
    });
  } catch (error) {
    console.error('Error removing feed:', error);
    return NextResponse.json(
      { error: `Failed to remove feed: ${error instanceof Error ? error.message : String(error)}` },
      { status: 500 }
    );
  }
}
