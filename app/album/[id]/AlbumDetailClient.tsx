'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useParams } from 'next/navigation';
import { ArrowLeft, Play, Pause, SkipBack, SkipForward, Volume2, Zap, Video, Info } from 'lucide-react';
import { useAudio } from '@/contexts/AudioContext';
import { useVideo } from '@/contexts/VideoContext';
import { useLightning } from '@/contexts/LightningContext';
import VideoPlayer from '@/components/VideoPlayer';
import { BitcoinConnectPayment } from '@/components/BitcoinConnect';
import type { RSSValue } from '@/lib/rss-parser';
import { createSlug } from '@/lib/album-index';
import { getDisplayYear, type AlbumDateInfo } from '@/lib/album-date';
import dynamic from 'next/dynamic';
import confetti from 'canvas-confetti';
import Dialog from '@/components/Dialog';
import PerformanceMonitor from '@/components/PerformanceMonitor';
import { safeLocalStorage } from '@/lib/safe-storage';
import { httpUrlOrUndefined } from '@/lib/http-url';
import { noteTitle } from '@/lib/boost-to-nostr-service';
import { albumRecipientsFor, recipientsFor, type PaymentRecipient } from '@/lib/payment-recipients';

// Dynamic import for ControlsBar
const ControlsBar = dynamic(() => import('@/components/ControlsBar'), {
  loading: () => (
    <div className="mb-8 p-4 bg-gray-800/20 rounded-lg animate-pulse">
      <div className="flex items-center gap-4">
        <div className="h-8 bg-gray-700/50 rounded w-24"></div>
        <div className="h-8 bg-gray-700/50 rounded w-20"></div>
        <div className="h-8 bg-gray-700/50 rounded w-16"></div>
        <div className="h-8 bg-gray-700/50 rounded w-20"></div>
      </div>
    </div>
  ),
  ssr: true
});

interface Track {
  title: string;
  duration: string;
  url: string;
  videoUrl?: string; // Video enclosure URL (HLS .m3u8 files)
  trackNumber: number;
  image?: string;
  value?: RSSValue; // Track-level podcast:value data
  paymentRecipients?: PaymentRecipient[]; // Pre-processed track payment recipients
  startTime?: number; // Chapter/segment start time in seconds
  endTime?: number; // Chapter/segment end time in seconds
  // Podcast GUIDs for Nostr boost tagging
  guid?: string; // Standard item GUID
  podcastGuid?: string; // podcast:guid at item level
  feedGuid?: string; // Feed-level GUID
  feedUrl?: string; // Feed URL for this track
  publisherGuid?: string; // Publisher GUID
  publisherUrl?: string; // Publisher URL
  imageUrl?: string; // Track artwork URL
}

interface RSSFunding {
  url: string;
  message?: string;
}

interface RSSPodRoll {
  url: string;
  title?: string;
  description?: string;
}


interface Album {
  title: string;
  artist: string;
  description: string;
  coverArt: string;
  tracks: Track[];
  releaseDate: string;
  originalRelease?: AlbumDateInfo;
  feedId: string;
  feedUrl?: string;
  funding?: RSSFunding[];
  podroll?: RSSPodRoll[];
  value?: RSSValue;
  publisher?: {
    feedGuid: string;
    feedUrl: string;
    medium: string;
  };
  paymentRecipients?: PaymentRecipient[];
  // Podcast GUIDs for Nostr boost tagging
  feedGuid?: string; // Feed-level GUID
  publisherGuid?: string; // Publisher GUID
  publisherUrl?: string; // Publisher URL
  imageUrl?: string; // Album artwork URL
}

interface AlbumDetailClientProps {
  albumTitle: string;
  initialAlbum: Album | null;
}

export default function AlbumDetailClient({ albumTitle, initialAlbum }: AlbumDetailClientProps) {
  const params = useParams();
  const albumId = (params?.id as string) || '';
  const { isLightningEnabled } = useLightning();
  const [album, setAlbum] = useState<Album | null>(initialAlbum);
  const [isLoading, setIsLoading] = useState(!initialAlbum);
  const [error, setError] = useState<string | null>(null);
  const [senderName, setSenderName] = useState('');
  const [boostAmount, setBoostAmount] = useState(50);
  const [boostMessage, setBoostMessage] = useState('');
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);
  const [showTrackBoostModal, setShowTrackBoostModal] = useState(false);
  const [trackBoostAmount, setTrackBoostAmount] = useState(50);
  const [trackBoostMessage, setTrackBoostMessage] = useState('');
  const [showTrackSplits, setShowTrackSplits] = useState(false);
  
  // Album boost modal state
  const [showAlbumBoostModal, setShowAlbumBoostModal] = useState(false);
  const [showAlbumSplits, setShowAlbumSplits] = useState(false);
  
  // Request deduplication refs
  const lastInitialAlbumTitleRef = useRef<string | null>(null);
  const videoLoadAttemptedRef = useRef(false);
  const loadAlbumWithRefreshCalledRef = useRef(false);

  // Global audio context
  const { 
    playAlbum: globalPlayAlbum, 
    currentTrack,
    isPlaying: globalIsPlaying,
    pause: globalPause,
    resume: globalResume,
    toggleShuffle
  } = useAudio();

  // Global video context
  const videoContext = useVideo();
  const {
    playVideo: globalPlayVideo,
    currentVideo,
    isPlaying: isVideoPlaying,
    pause: pauseVideo,
    resume: resumeVideo,
    updateCurrentTime,
    updateDuration
  } = videoContext;

  // Video playback state
  const [playingVideoTrack, setPlayingVideoTrack] = useState<Track | null>(null);
  const videoPlayerRef = useRef<HTMLDivElement>(null);
  
  // Track view state (audio or video)
  const [trackView, setTrackView] = useState<'audio' | 'video'>('audio');

  // Lightning payment handlers
  const handleBoostSuccess = (response: any) => {
    setShowAlbumBoostModal(false);
    setBoostMessage(''); // Clear the message input after successful boost
    
    // Trigger multiple confetti bursts for dramatic effect
    // Wrapped in try/catch for privacy browsers that block canvas (e.g., DuckDuckGo)
    try {
      const count = 200;
      const defaults = {
        origin: { y: 0.7 },
        colors: ['#FFD700', '#FFA500', '#FF8C00', '#FFE55C', '#FFFF00']
      };

      const fire = (particleRatio: number, opts: any) => {
        confetti(Object.assign({}, defaults, opts, {
          particleCount: Math.floor(count * particleRatio)
        }));
      };

      fire(0.25, {
        spread: 26,
        startVelocity: 55,
      });
      fire(0.2, {
        spread: 60,
      });
      fire(0.35, {
        spread: 100,
        decay: 0.91,
        scalar: 0.8
      });
      fire(0.1, {
        spread: 120,
        startVelocity: 25,
        decay: 0.92,
        scalar: 1.2
      });
      fire(0.1, {
        spread: 120,
        startVelocity: 45,
      });
    } catch (e) {
      // Canvas-based confetti may be blocked by privacy browsers
    }
  };

  // The close button and Escape. A payment that runs goes on (lib/boost-runs.ts)
  const closeAlbumBoost = () => setShowAlbumBoostModal(false);
  const closeTrackBoost = () => {
    setShowTrackBoostModal(false);
    setSelectedTrack(null);
  };

  const handleBoostError = (error: string) => {
    console.error('❌ Boost failed:', error);
  };

  // Who a boost of this song pays (lib/payment-recipients.ts). The album's copy of the song is the newest one
  const getTrackPaymentRecipients = (track: Track) => {
    const title = track.title.trim().toLowerCase();
    return recipientsFor(album?.tracks?.find((t) => t.title.trim().toLowerCase() === title) || track, album);
  };
  
  // Helper to check if a track has video
  const isVideoTrack = (track: Track): boolean => {
    return !!track.videoUrl;
  };

  // Helper to check if a track has audio
  const isAudioTrack = (track: Track): boolean => {
    return !!track.url;
  };

  // Helper to get video URL from a track
  const getVideoUrl = (track: Track): string | undefined => {
    return track.videoUrl;
  };

  // Check if album has video tracks (check both album and initialAlbum)
  const hasVideoTracks = useMemo(() => {
    const albumHasVideos = album?.tracks?.some(track => isVideoTrack(track)) || false;
    const initialHasVideos = initialAlbum?.tracks?.some(track => isVideoTrack(track)) || false;
    const hasVideos = albumHasVideos || initialHasVideos;

    return hasVideos;
  }, [album, initialAlbum]);

  // Filter tracks based on trackView (use album tracks, fallback to initialAlbum)
  const filteredTracks = useMemo(() => {
    const tracksToUse = album?.tracks || initialAlbum?.tracks || [];
    if (tracksToUse.length === 0) return [];

    if (trackView === 'video') {
      // Video tab: show tracks with videoUrl
      return tracksToUse.filter(track => isVideoTrack(track));
    } else {
      // Tracks tab: show tracks with audio url (may also have video)
      return tracksToUse.filter(track => isAudioTrack(track));
    }
  }, [album, initialAlbum, trackView]);
  
  // Background state
  const [backgroundImage, setBackgroundImage] = useState<string | null>(null);
  const [isClient, setIsClient] = useState(false);
  const [backgroundLoaded, setBackgroundLoaded] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const preloadAttemptedRef = useRef(false);

  useEffect(() => {
    setIsClient(true);
    
    const checkDevice = () => {
      setIsDesktop(window.innerWidth > 768);
    };
    
    checkDevice();
    window.addEventListener('resize', checkDevice);
    return () => window.removeEventListener('resize', checkDevice);
  }, []);


  // Load album data if not provided
  useEffect(() => {
    if (!initialAlbum) {
      loadAlbum();
      return;
    }
    
    // Only initialize once to prevent infinite loops
    const currentTitle = initialAlbum.title;
    if (lastInitialAlbumTitleRef.current === null) {
      // First time initialization
      lastInitialAlbumTitleRef.current = currentTitle;
      setAlbum(initialAlbum);
      setIsLoading(false);
    }
    // Don't update on subsequent renders - the album state is already set
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once on mount to prevent infinite loops

  // Load album to get video URLs (non-blocking, uses refresh=1 to fetch from RSS if missing from cache)
  const loadAlbumWithRefresh = useCallback(async () => {
    // Prevent multiple simultaneous calls
    if (loadAlbumWithRefreshCalledRef.current) {
      return;
    }
    loadAlbumWithRefreshCalledRef.current = true;
    
    try {
      // Use the actual URL parameter (albumId) if available, otherwise derive from title
      // Fallback to deriving from title if params not available (e.g., during SSR)
      const slugFromId = albumId && albumId.trim() ? albumId : null;
      const albumSlug = slugFromId || createSlug(albumTitle);
      
      // Use refresh=1 to force RSS parsing and get video URLs (only called when videos are missing)
      const apiUrl = `/api/album/${encodeURIComponent(albumSlug)}?refresh=1`;
      
      const response = await fetch(apiUrl);
      
      if (!response.ok) {
        console.error(`Failed to load album with videos: ${response.status} ${response.statusText}`);
        loadAlbumWithRefreshCalledRef.current = false; // Reset on error
        return;
      }

      const data = await response.json();
      
      if (data.album) {
        // Check if we got video URLs
        const hasNewVideoUrls = data.album.tracks?.some((track: Track) => track.videoUrl);
        
        // Use functional update to access current album state without dependency
        setAlbum(currentAlbum => {
          const currentHasVideoUrls = currentAlbum?.tracks?.some((track: Track) => track.videoUrl);
          
          // Only update if we got video URLs that were missing (prevents unnecessary updates)
          if (hasNewVideoUrls && !currentHasVideoUrls) {
            setError(null);
            return data.album;
          }
          return currentAlbum; // No change needed
        });
      }
    } catch (err) {
      console.error('Error loading album with videos:', err);
      loadAlbumWithRefreshCalledRef.current = false; // Reset on error
    }
  }, [albumTitle, albumId]); // Removed album to prevent infinite loop - we check current state inside the function

  // Separate useEffect for loading videos when missing from static cache
  useEffect(() => {
    if (!initialAlbum || videoLoadAttemptedRef.current) return;
    
    // Check if album should have video URLs but doesn't (static cache might be missing them)
    const albumsWithVideo = [
      'the-satellite-spotlight',
      'satellite-spotlight',
      'satellite-spotlight-sprouting-symphonies-citybeach-tracks',
      'autumn-rust',
      'autumn rust',
      'satellite-spotlight-autumn-rust-the-doerfels-tracks'
    ];
    
    // Use albumId from URL params if available, otherwise derive from title
    const albumSlugFromId = albumId || '';
    const albumSlugFromTitle = createSlug(albumTitle);
    
    // Check both the URL slug and the title-derived slug
    const shouldHaveVideo = albumsWithVideo.some(videoAlbum => 
      albumSlugFromId.includes(videoAlbum) || 
      albumSlugFromTitle.includes(videoAlbum) || 
      albumTitle.toLowerCase().includes('satellite spotlight') ||
      albumTitle.toLowerCase().includes('autumn rust')
    );
    
    // Check if any tracks have video URLs
    const hasVideoUrls = initialAlbum.tracks?.some((track: Track) => track.videoUrl);
    
    // If album should have videos but doesn't, load them in background (non-blocking)
    if (shouldHaveVideo && !hasVideoUrls) {
      videoLoadAttemptedRef.current = true;
      // Load videos in background after page is fully rendered
      // Use longer delay to ensure page is interactive before making API call
      const loadVideos = () => {
        loadAlbumWithRefresh();
      };
      
      // Use requestIdleCallback with longer timeout to ensure page is fully loaded
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        const idleCallbackId = requestIdleCallback(loadVideos, { timeout: 2000 });
        return () => cancelIdleCallback(idleCallbackId);
      } else {
        // Delay to let initial render complete and page become interactive
        const timeoutId = setTimeout(loadVideos, 1000);
        return () => clearTimeout(timeoutId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once on mount to prevent infinite loops

  // Separate useEffect for background image preloading to avoid re-running API calls
  useEffect(() => {
    if (initialAlbum && initialAlbum.coverArt && !preloadAttemptedRef.current) {
      preloadAttemptedRef.current = true;
      preloadBackgroundImage(initialAlbum);
    }
  }, [initialAlbum]);

  // Scroll to video player when it opens
  useEffect(() => {
    if (playingVideoTrack && playingVideoTrack.videoUrl && videoPlayerRef.current) {
      // Small delay to ensure the video player is rendered
      setTimeout(() => {
        videoPlayerRef.current?.scrollIntoView({ 
          behavior: 'smooth', 
          block: 'center' 
        });
      }, 100);
    }
  }, [playingVideoTrack]);

  // Load saved sender name from localStorage
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedSenderName = safeLocalStorage.getItem('boost-sender-name');
      if (savedSenderName) {
        setSenderName(savedSenderName);
      }
    }
  }, []);

  // Save sender name to localStorage when it changes
  useEffect(() => {
    if (typeof window !== 'undefined' && senderName.trim()) {
      safeLocalStorage.setItem('boost-sender-name', senderName.trim());
    }
  }, [senderName]);

  const preloadBackgroundImage = async (albumData: Album) => {
    if (!albumData.coverArt) {
      setBackgroundLoaded(true);
      return;
    }
    
    try {
      const isGif = albumData.coverArt.toLowerCase().includes('.gif');
      
      // Add preload link to head for faster loading (browser will start downloading immediately)
      const preloadLink = document.createElement('link');
      preloadLink.rel = 'preload';
      preloadLink.as = 'image';
      preloadLink.href = albumData.coverArt;
      if ('fetchPriority' in preloadLink) {
        (preloadLink as any).fetchPriority = 'high';
      }
      document.head.appendChild(preloadLink);
      
      // Set background image URL immediately so it can start loading
      setBackgroundImage(albumData.coverArt);
      setBackgroundLoaded(true);
      
      // Also preload in an img element for better browser caching
      // For GIFs, use eager loading and high priority
      const img = document.createElement('img');
      img.decoding = 'async';
      img.loading = isGif ? 'eager' : 'lazy';
      if ('fetchPriority' in img) {
        (img as any).fetchPriority = 'high';
      }
      img.src = albumData.coverArt;
      // Don't wait for this - let it load in the background
    } catch (error) {
      // On error, still try to show the image
      setBackgroundImage(albumData.coverArt);
      setBackgroundLoaded(true);
    }
  };

  const loadAlbum = useCallback(async () => {
    try {
      setIsLoading(true);
      
      // Convert album title back to URL slug format for API call
      const albumSlug = createSlug(albumTitle);
      
      // Only refresh if explicitly requested via URL parameter
      // Don't force refresh for video albums - let the cache work
      const urlParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
      const hasRefreshParam = urlParams.get('refresh') === '1' || urlParams.get('nocache') === '1';
      
      // Use the new individual album endpoint that does live RSS parsing with GUID data
      // Only add refresh parameter if explicitly requested
      const apiUrl = hasRefreshParam
        ? `/api/album/${encodeURIComponent(albumSlug)}?refresh=1`
        : `/api/album/${encodeURIComponent(albumSlug)}`;
      
      const response = await fetch(apiUrl);
      
      if (!response.ok) {
        throw new Error('Failed to load album');
      }

      const data = await response.json();
      
      if (data.album) {
        setAlbum(data.album);
        setError(null);
        
        // Always set background image for vibrant album backgrounds
        if (data.album.coverArt && !preloadAttemptedRef.current) {
          preloadAttemptedRef.current = true;
          preloadBackgroundImage(data.album);
        }
      } else {
        setError('Album not found');
      }
    } catch (err) {
      console.error('Error loading album:', err);
      setError('Failed to load album');
    } finally {
      setIsLoading(false);
    }

  }, [albumTitle]);

  const handlePlayAlbum = () => {
    if (!album) return;
    
    // Stop video if currently playing
    if (playingVideoTrack || isVideoPlaying) {
      if (pauseVideo) pauseVideo();
      setPlayingVideoTrack(null);
    }
    
    // Play audio tracks (hero art should just start the album)
    const audioTracks = album.tracks.map(track => ({
      ...track,
      artist: album.artist,
      album: album.title,
      image: track.image || album.coverArt,
      recipients: recipientsFor(track, album)
    }));
    
    globalPlayAlbum(audioTracks, 0, album.title);
  };

  const handlePlayTrack = (track: Track, index: number) => {
    if (!album) return;
    
    // Stop video if currently playing
    if (playingVideoTrack || isVideoPlaying) {
      if (pauseVideo) pauseVideo();
      setPlayingVideoTrack(null);
    }
    
    const audioTracks = album.tracks.map(t => ({
      ...t,
      artist: album.artist,
      album: album.title,
      image: t.image || album.coverArt,
      recipients: recipientsFor(t, album)
    }));
    
    globalPlayAlbum(audioTracks, index, album.title);
  };

  const handlePlayVideo = (track: Track) => {
    const videoUrl = getVideoUrl(track);
    if (!videoUrl) {
      return;
    }

    // Pause audio if playing
    if (globalIsPlaying) {
      globalPause();
    }

    // Play video with chapter support (startTime/endTime)
    globalPlayVideo({
      title: track.title,
      duration: track.duration,
      videoUrl: videoUrl,
      trackNumber: track.trackNumber,
      image: track.image,
      artist: album?.artist,
      album: album?.title,
      startTime: track.startTime, // Chapter start time in seconds
      endTime: track.endTime, // Chapter end time in seconds
      value: track.value,
      recipients: recipientsFor(track, album),
      guid: track.guid,
      podcastGuid: track.podcastGuid,
      feedGuid: track.feedGuid || album?.feedGuid,
      feedUrl: track.feedUrl || album?.feedUrl,
      publisherGuid: track.publisherGuid || album?.publisherGuid,
      publisherUrl: track.publisherUrl || album?.publisherUrl,
      imageUrl: track.imageUrl
    }, album?.title);
    
    setPlayingVideoTrack(track);
  };


  const isTrackPlaying = (track: Track) => {
    return currentTrack?.url === track.url && globalIsPlaying;
  };

  const formatDuration = (duration: string): string => {
    if (!duration) return '0:00';
    if (duration.includes(':')) return duration;
    
    const seconds = parseInt(duration);
    if (!isNaN(seconds)) {
      const mins = Math.floor(seconds / 60);
      const secs = seconds % 60;
      return `${mins}:${secs.toString().padStart(2, '0')}`;
    }
    return duration;
  };

  const getReleaseYear = () => {
    if (!album) return '';
    return getDisplayYear(album);
  };

  const getAlbumSlug = (albumData: Album) => {
    return albumData.title
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
  };

  const getPublisherSlug = (publisherName: string) => {
    return publisherName
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
  };


  if (isLoading) {
    return (
      <div className="min-h-screen bg-black text-white">
        {/* Header Skeleton */}
        <header className="bg-black/50 backdrop-blur-md border-b border-white/10 sticky top-0 z-50">
          <div className="container mx-auto px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className="w-9 h-9 bg-gray-700 rounded-lg animate-pulse"></div>
                <div className="hidden sm:flex items-center gap-2">
                  <div className="w-32 h-4 bg-gray-700 rounded animate-pulse"></div>
                  <div className="w-2 h-4 bg-gray-700 rounded animate-pulse"></div>
                  <div className="w-24 h-4 bg-gray-700 rounded animate-pulse"></div>
                </div>
              </div>
              <div className="hidden sm:block">
                <div className="w-20 h-4 bg-gray-700 rounded animate-pulse"></div>
              </div>
            </div>
          </div>
        </header>

        {/* Album Hero Section Skeleton */}
        <div className="container mx-auto px-4 py-8">
          <div className="max-w-4xl mx-auto">
            <div className="flex flex-col lg:flex-row gap-6 items-start">
              {/* Album Artwork Skeleton */}
              <div className="flex-shrink-0 mx-auto lg:mx-0">
                <div className="w-64 h-64 lg:w-80 lg:h-80 bg-gray-700 rounded-xl animate-pulse"></div>
              </div>

              {/* Album Info Skeleton */}
              <div className="flex-1 text-center lg:text-left">
                <div className="mb-4">
                  <div className="h-12 lg:h-16 bg-gray-700 rounded animate-pulse mb-2"></div>
                  <div className="h-6 lg:h-8 bg-gray-700 rounded animate-pulse mb-2"></div>
                  <div className="h-4 bg-gray-700 rounded animate-pulse mb-4"></div>
                  
                  <div className="flex items-center justify-center lg:justify-start gap-4 mb-6">
                    <div className="h-4 bg-gray-700 rounded animate-pulse w-16"></div>
                    <div className="h-4 bg-gray-700 rounded animate-pulse w-20"></div>
                  </div>

                  <div className="max-w-2xl mx-auto lg:mx-0 mb-6 bg-gray-800/30 rounded-xl p-6">
                    <div className="space-y-2">
                      <div className="h-4 bg-gray-700 rounded animate-pulse"></div>
                      <div className="h-4 bg-gray-700 rounded animate-pulse"></div>
                      <div className="h-4 bg-gray-700 rounded animate-pulse w-3/4"></div>
                    </div>
                  </div>
                </div>

                {/* Play Controls Skeleton */}
                <div className="flex items-center justify-center lg:justify-start gap-4 mb-6">
                  <div className="h-12 bg-gray-700 rounded-full animate-pulse w-32"></div>
                  <div className="h-12 bg-gray-700 rounded-full animate-pulse w-12"></div>
                  <div className="h-12 bg-gray-700 rounded-full animate-pulse w-20"></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Track List Skeleton */}
        <div className="container mx-auto px-4 pb-8">
          <div className="max-w-4xl mx-auto">
            <div className="bg-black/30 backdrop-blur-sm rounded-xl border border-white/20 overflow-hidden">
              <div className="p-6 border-b border-white/10">
                <div className="h-8 bg-gray-700 rounded animate-pulse w-24"></div>
              </div>
              
              <div className="divide-y divide-white/5">
                {Array.from({ length: 5 }).map((_, index) => (
                  <div key={index} className="flex items-center gap-4 p-4">
                    <div className="w-8 h-4 bg-gray-700 rounded animate-pulse"></div>
                    <div className="w-12 h-12 bg-gray-700 rounded animate-pulse"></div>
                    <div className="flex-1">
                      <div className="h-4 bg-gray-700 rounded animate-pulse mb-1"></div>
                      <div className="h-3 bg-gray-700 rounded animate-pulse w-1/2"></div>
                    </div>
                    <div className="h-4 bg-gray-700 rounded animate-pulse w-12"></div>
                    <div className="h-8 bg-gray-700 rounded-lg animate-pulse w-16"></div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom spacing */}
        <div className="h-24" />
      </div>
    );
  }

  if (error || (!album && !isLoading)) {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center">
        <h1 className="text-2xl font-semibold mb-4">{error || 'Album not found'}</h1>
        <Link 
          href="/"
          className="text-blue-400 hover:text-blue-300 transition-colors"
        >
          ← Back to albums
        </Link>
      </div>
    );
  }

  // TypeScript guard: album is guaranteed to be non-null here or we're loading
  if (!album) {
    // Still loading, show spinner
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-white"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen text-white relative overflow-hidden">
      <style jsx>{`
        .text-shadow {
          text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8), 0 2px 8px rgba(0, 0, 0, 0.5);
        }
        .text-shadow-sm {
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
        }
      `}</style>
      {/* Dynamic Background with Bloodshot Lies fallback */}
      <div className="fixed inset-0 z-0">
        {/* Primary album background */}
        {backgroundImage && backgroundLoaded ? (
          <Image
            src={backgroundImage}
            alt={`${album.title} background`}
            fill
            className="object-cover w-full h-full"
            priority
            unoptimized={
              // Bypass optimization for GIFs and problematic PNGs from doerfelverse.com
              backgroundImage.toLowerCase().includes('.gif') ||
              (backgroundImage.includes('doerfelverse.com') && backgroundImage.toLowerCase().includes('.png'))
            }
            quality={90}
            sizes="100vw"
          />
        ) : (
          /* Fallback to default background */
          <div className="w-full h-full bg-gradient-to-br from-gray-900 to-black"></div>
        )}
        
        {/* Very subtle gradient overlay for text readability */}
        <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/30"></div>
      </div>

      {/* Content */}
      <div className="relative z-10">
        {/* Header */}
        <header className="bg-black/50 backdrop-blur-md border-b border-white/10 sticky top-0 z-50">
          <div className="container mx-auto px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <Link
                  href="/"
                  className="p-2 hover:bg-white/10 rounded-lg transition-colors group"
                  title="Back to albums"
                  suppressHydrationWarning
                >
                  <ArrowLeft className="w-5 h-5 group-hover:scale-110 transition-transform" />
                </Link>
                
                <div className="hidden sm:flex items-center gap-2 text-sm">
                  <Link href="/" className="text-gray-400 hover:text-white transition-colors" suppressHydrationWarning>
                    Into the Doerfel-Verse
                  </Link>
                  <span className="text-gray-600">/</span>
                  <span className="font-medium truncate max-w-[200px]">{album.title}</span>
                </div>
              </div>

              {/* Desktop Version Info */}
              <div className="hidden sm:block text-xs text-gray-400">
                {album.tracks.length} tracks • {getReleaseYear()}
              </div>
            </div>
          </div>
        </header>

        <main>
        {/* Album Hero Section */}
        <div className="container mx-auto px-4 py-8">
          <div className="max-w-4xl mx-auto">
            <div className="flex flex-col lg:flex-row gap-6 items-start">
              {/* Album Artwork */}
              <div className="flex-shrink-0 mx-auto lg:mx-0">
                <div className="w-64 h-64 lg:w-80 lg:h-80 relative rounded-xl shadow-2xl overflow-hidden border border-white/20 group cursor-pointer">
                  <Image
                    src={album.coverArt}
                    alt={album.title}
                    fill
                    className="object-cover"
                    priority
                    sizes="(min-width: 1024px) 320px, 256px"
                    unoptimized={
                      // Bypass optimization for GIFs and problematic PNGs from doerfelverse.com
                      album.coverArt.toLowerCase().includes('.gif') ||
                      (album.coverArt.includes('doerfelverse.com') && album.coverArt.toLowerCase().includes('.png'))
                    }
                  />
                  
                  {/* Play Button Overlay */}
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 has-[:focus-visible]:opacity-100 transition-opacity flex items-center justify-center">
                    <button
                      onClick={handlePlayAlbum}
                      className="p-4 lg:p-6 bg-white/20 backdrop-blur-sm border border-white/40 text-white rounded-full hover:scale-110 hover:bg-white/30 transition-all shadow-2xl"
                      title={`Play ${album.title}`}
                    >
                      <svg className="w-8 h-8 lg:w-12 lg:h-12 ml-1" fill="currentColor" viewBox="0 0 24 24">
                        <path d="M8 5v14l11-7z"/>
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              {/* Album Info */}
              <div className="flex-1 text-center lg:text-left">
                <div className="mb-4 bg-black/60 backdrop-blur-sm p-4 rounded-lg">
                  <h1 className="text-4xl lg:text-5xl font-bold mb-2 text-white text-shadow">
                    {album.title}
                  </h1>
                  <p className="text-xl lg:text-2xl text-gray-300 mb-2 text-shadow-sm">{album.artist}</p>
                  
                  {/* Publisher Link */}
                  {album.publisher && (
                    <div className="mb-4">
                      <Link
                        href={`/publisher/${getPublisherSlug(album.artist)}`}
                        className="inline-flex items-center gap-2 text-sm text-white hover:text-yellow-400 transition-colors underline underline-offset-2 text-shadow-sm"
                        title={`View all albums by ${album.artist}`}
                      >
                        <span className="w-1.5 h-1.5 bg-blue-400 rounded-full"></span>
                        View all albums by {album.artist}
                      </Link>
                    </div>
                  )}
                  
                  <div className="flex items-center justify-center lg:justify-start gap-4 text-sm text-gray-200 mb-6 text-shadow-sm">
                    <span className="flex items-center gap-1">
                      <span className="w-2 h-2 bg-blue-400 rounded-full"></span>
                      {getReleaseYear()}
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2 h-2 bg-green-400 rounded-full"></span>
                      {album.tracks.length} tracks
                    </span>
                  </div>

                  {album.description && (
                    <div className="max-w-2xl mx-auto lg:mx-0 mb-2 bg-black/30 backdrop-blur-sm rounded-xl border border-white/20 p-6">
                      <p className="text-white leading-relaxed">{album.description}</p>
                    </div>
                  )}

                </div>


                {/* Play Controls */}
                <div className="flex items-center justify-center lg:justify-start gap-4 mb-6">
                  <button
                    onClick={handlePlayAlbum}
                    className="flex items-center gap-2 px-8 py-3 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 rounded-full transition-all duration-200 shadow-lg hover:shadow-xl transform hover:scale-105"
                  >
                    <Play className="w-5 h-5" />
                    <span className="font-semibold">Play Album</span>
                  </button>
                  
                  <button
                    onClick={() => toggleShuffle()}
                    className="p-3 bg-white/10 hover:bg-white/20 rounded-full transition-all backdrop-blur-sm border-2 border-white/40 hover:border-white/60 shadow-lg"
                    title="Shuffle"
                  >
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                      <path d="M14.83 13.41L13.42 14.82L16.55 17.95L14.5 20H20V14.5L17.96 16.54L14.83 13.41M14.5 4L16.54 6.04L4 18.59L5.41 20L17.96 7.46L20 9.5V4M10.59 9.17L5.41 4L4 5.41L9.17 10.58L10.59 9.17Z"/>
                    </svg>
                  </button>
                  
                  {/* Album Boost Button */}
                  {isLightningEnabled && (
                    <button
                      onClick={() => setShowAlbumBoostModal(true)}
                      className="flex items-center gap-2 px-4 py-3 bg-gradient-to-r from-yellow-500 to-orange-600 text-white rounded-full font-semibold transition-all duration-200 hover:from-yellow-400 hover:to-orange-500 hover:shadow-lg transform hover:scale-105 active:scale-95 touch-manipulation min-w-[44px] min-h-[44px]"
                    >
                      <Zap className="w-4 h-4" />
                      <span>Boost</span>
                    </button>
                  )}
                </div>

                {/* Funding Information - Support This Artist. http(s) links only, also from a cache
                    written before the parser checked the scheme (docs/wallet-storage.md, IT-2). */}
                {(() => {
                  const fundingLinks = (album.funding ?? []).flatMap((funding) => {
                    const url = httpUrlOrUndefined(funding.url);
                    return url ? [{ ...funding, url }] : [];
                  });
                  return fundingLinks.length > 0 && (
                  <div className="mb-8">
                    <h2 className="text-lg font-semibold mb-3 text-white text-center lg:text-left">Support This Artist</h2>
                    <div className="flex flex-wrap justify-center lg:justify-start gap-3">
                      {fundingLinks.map((funding, index) => (
                        <a
                          key={index}
                          href={funding.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white px-4 py-2 rounded-full text-sm font-medium transition-all transform hover:scale-105 flex items-center gap-2"
                        >
                          💝 {funding.message || 'Support'}
                        </a>
                      ))}
                    </div>
                  </div>
                  );
                })()}


              </div>
            </div>
          </div>
        </div>

        {/* Track List */}
        <div className="container mx-auto px-4 pb-8">
          <div className="max-w-4xl mx-auto">
            <div className="bg-black/70 backdrop-blur-sm rounded-xl border border-white/20 overflow-hidden">
              <div className="p-6 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setTrackView('audio');
                      // Stop video player when switching to audio view
                      if (playingVideoTrack || isVideoPlaying) {
                        pauseVideo();
                        setPlayingVideoTrack(null);
                      }
                    }}
                    aria-pressed={trackView === 'audio'}
                    className={`px-4 py-2 rounded-lg text-lg font-bold transition-all ${
                      trackView === 'audio'
                        ? 'bg-white/20 text-white shadow-sm'
                        : 'text-gray-400 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    Tracks
                  </button>
                  {hasVideoTracks && (
                    <button
                      onClick={() => setTrackView('video')}
                      aria-pressed={trackView === 'video'}
                      className={`px-4 py-2 rounded-lg text-lg font-bold transition-all ${
                        trackView === 'video'
                          ? 'bg-white/20 text-white shadow-sm'
                          : 'text-gray-400 hover:text-white hover:bg-white/10'
                      }`}
                    >
                      Video
                    </button>
                  )}
                </div>
              </div>
              
              <div className="divide-y divide-white/5">
                {filteredTracks.map((track, index) => {
                  const isCurrentTrack = currentTrack?.url === track.url;
                  const isCurrentlyPlaying = isTrackPlaying(track);
                  // Find the original index in album.tracks (or initialAlbum.tracks) for handlePlayTrack
                  const tracksToSearch = album?.tracks || initialAlbum?.tracks || [];
                  const originalIndex = tracksToSearch.findIndex(t => t.trackNumber === track.trackNumber);
                  const finalIndex = originalIndex !== -1 ? originalIndex : index;
                  // Respect current tab: video tab plays video, tracks tab plays audio
                  const play = () => {
                    if (trackView === 'video' && isVideoTrack(track)) {
                      handlePlayVideo(track);
                    } else {
                      handlePlayTrack(track, finalIndex);
                    }
                  };

                  return (
                    <div
                      key={track.trackNumber}
                      className={`flex items-center gap-4 p-4 hover:bg-white/5 transition-colors cursor-pointer group ${
                        isCurrentTrack ? 'bg-white/10' : ''
                      }`}
                      onClick={play}
                    >
                      {/* Track Number / Play Icon */}
                      <div className="w-8 flex items-center justify-center">
                        {isCurrentlyPlaying ? (
                          <div className="w-4 h-4 flex items-center justify-center">
                            <div className="w-1 h-3 bg-blue-400 animate-pulse mr-0.5"></div>
                            <div className="w-1 h-2 bg-blue-400 animate-pulse delay-75 mr-0.5"></div>
                            <div className="w-1 h-4 bg-blue-400 animate-pulse delay-150"></div>
                          </div>
                        ) : (
                          <span className={`text-sm font-medium ${isCurrentTrack ? 'text-blue-400' : 'text-gray-200 group-hover:text-white'} text-shadow-sm`}>
                            {index + 1}
                          </span>
                        )}
                      </div>

                      {/* Track Artwork: the button of the track. The row does the same for a mouse. */}
                      <button
                        type="button"
                        className="w-12 h-12 relative flex-shrink-0 rounded overflow-hidden cursor-pointer"
                        aria-label={`${trackView === 'video' ? 'Play video' : 'Play'} ${track.title}`}
                        aria-current={currentTrack && isCurrentTrack ? 'true' : undefined}
                        onClick={(e) => {
                          e.stopPropagation(); // One press starts the track once: the row has a click handler too
                          play();
                        }}
                      >
                        <Image
                          src={track.image || album.coverArt}
                          alt=""
                          fill
                          className="object-cover"
                          sizes="48px"
                          unoptimized={
                            // Bypass optimization for GIFs and problematic PNGs from doerfelverse.com
                            (track.image || album.coverArt).toLowerCase().includes('.gif') ||
                            ((track.image || album.coverArt).includes('doerfelverse.com') && (track.image || album.coverArt).toLowerCase().includes('.png'))
                          }
                        />
                        <span className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 [:focus-visible>&]:opacity-100 transition-opacity flex items-center justify-center">
                          <Play className="w-4 h-4 text-white" />
                        </span>
                      </button>

                      {/* Track Info */}
                      <div className="flex-1 min-w-0">
                        <h3 className={`font-medium truncate ${
                          isCurrentTrack ? 'text-blue-400' : 'text-white'
                        }`}>
                          {track.title}
                        </h3>
                        <p className="text-sm text-gray-300 truncate text-shadow-sm">{album.artist}</p>
                      </div>

                      {/* Duration */}
                      <div className="text-sm text-gray-200 font-mono text-shadow-sm">
                        {formatDuration(track.duration)}
                      </div>

                      {/* Video Play Button - only show in Video tab */}
                      {trackView === 'video' && isVideoTrack(track) && (
                        <div 
                          className="flex items-center justify-center ml-2"
                          onClick={(e) => {
                            e.stopPropagation(); // Prevent track play when clicking video
                          }}
                        >
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePlayVideo(track);
                            }}
                            className="inline-flex items-center gap-2 bg-gradient-to-r from-purple-500 to-pink-600 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-all duration-200 hover:from-purple-400 hover:to-pink-500 hover:shadow-lg transform hover:scale-105 active:scale-95"
                            title="Play video"
                            aria-label={`Video: ${track.title}`}
                          >
                            <Video className="w-4 h-4" />
                            <span className="hidden sm:inline">Video</span>
                          </button>
                        </div>
                      )}

                      {/* Track Lightning Boost Button */}
                      {isLightningEnabled && (
                        <div 
                          className="flex items-center justify-center ml-2"
                          onClick={(e) => {
                            e.stopPropagation(); // Prevent track play when clicking boost
                          }}
                        >
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedTrack(track);
                              setShowTrackBoostModal(true);
                            }}
                            aria-label={`Boost ${track.title}`}
                            className="inline-flex items-center gap-2 bg-gradient-to-r from-yellow-500 to-orange-600 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-all duration-200 hover:from-yellow-400 hover:to-orange-500 hover:shadow-lg transform hover:scale-105 active:scale-95 touch-manipulation min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0"
                          >
                            <Zap className="w-4 h-4" />
                            <span className="hidden sm:inline">Boost</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Video Player Section */}
        {playingVideoTrack && playingVideoTrack.videoUrl && (
          <div ref={videoPlayerRef} className="container mx-auto px-2 sm:px-4 pb-24 sm:pb-8">
            <div className="max-w-4xl mx-auto">
              <div className="bg-black/70 backdrop-blur-sm rounded-xl border border-white/20 overflow-hidden">
                <div className="p-3 sm:p-6 border-b border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <h2 className="text-lg sm:text-2xl font-bold text-shadow">Video Player</h2>
                    <p className="text-xs sm:text-sm text-gray-300 mt-1 truncate">{playingVideoTrack.title}</p>
                  </div>
                  <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
                    {/* Video Boost Button */}
                    {isLightningEnabled && (
                      <button
                        onClick={() => {
                          setSelectedTrack(playingVideoTrack);
                          setShowTrackBoostModal(true);
                        }}
                        className="inline-flex items-center gap-1 sm:gap-2 bg-gradient-to-r from-yellow-500 to-orange-600 text-white px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-all duration-200 hover:from-yellow-400 hover:to-orange-500 hover:shadow-lg transform hover:scale-105 active:scale-95 touch-manipulation min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0"
                        title="Boost this video"
                      >
                        <Zap className="w-4 h-4" />
                        <span className="hidden sm:inline">Boost</span>
                      </button>
                    )}
                    <button
                      onClick={() => {
                        pauseVideo();
                        setPlayingVideoTrack(null);
                      }}
                      className="p-2 sm:p-2 hover:bg-white/10 rounded-lg transition-colors touch-manipulation min-w-[44px] min-h-[44px] flex items-center justify-center"
                      title="Close video player"
                    >
                      <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
                <div className="p-2 sm:p-6">
                  <VideoPlayer
                    videoUrl={playingVideoTrack.videoUrl}
                    startTime={playingVideoTrack.startTime} // Chapter start time in seconds
                    endTime={playingVideoTrack.endTime} // Chapter end time in seconds
                    seekTime={videoContext.seekRequest ?? undefined} // Sync seek request from context (chapter-relative)
                    autoPlay={true} // Auto-play when video is selected
                    externalIsPlaying={isVideoPlaying} // Sync play/pause from global now playing bar
                    onEnded={() => {
                      setPlayingVideoTrack(null);
                    }}
                    onTimeUpdate={(time) => {
                      // VideoPlayer now passes display time (chapter-relative if playing a chapter, otherwise absolute)
                      // So we can use it directly - no need to recalculate
                      // This ensures the global now playing bar shows the same time as the main player
                      if (updateCurrentTime) {
                        updateCurrentTime(time);
                      }
                    }}
                    onPlay={() => {
                      // Update VideoContext play state for now playing bar sync
                      resumeVideo();
                    }}
                    onPause={() => {
                      // Update VideoContext pause state for now playing bar sync
                      pauseVideo();
                    }}
                    onDurationChange={(duration) => {
                      // VideoPlayer now passes display duration (chapter duration if playing a chapter, otherwise full video duration)
                      // So we can use it directly - no need to recalculate
                      // This ensures the global now playing bar shows the same duration as the main player
                      if (updateDuration) {
                        updateDuration(duration);
                      }
                      
                      // Update track duration if it's missing or 0:00
                      if (playingVideoTrack && (!playingVideoTrack.duration || playingVideoTrack.duration === '0:00')) {
                        const mins = Math.floor(duration / 60);
                        const secs = Math.floor(duration % 60);
                        const formattedDuration = `${mins}:${secs.toString().padStart(2, '0')}`;
                        
                        // Update the track in the album's tracks array
                        if (album) {
                          const updatedTracks = album.tracks.map(t => 
                            t.videoUrl === playingVideoTrack.videoUrl && t.title === playingVideoTrack.title
                              ? { ...t, duration: formattedDuration }
                              : t
                          );
                          setAlbum({ ...album, tracks: updatedTracks });
                        }
                        
                        // Update the playing video track
                        setPlayingVideoTrack({ ...playingVideoTrack, duration: formattedDuration });
                      }
                    }}
                    className="w-full"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        </main>

        {/* Album Boost Modal */}
        {isLightningEnabled && showAlbumBoostModal && album && (
          <Dialog
            label={`Boost ${album.title}`}
            onClose={closeAlbumBoost}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
          >
            <div className="relative bg-gradient-to-b from-gray-900 to-black rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[85vh] sm:max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-300">
              {/* Header with Album Art */}
              <div className="relative">
                <div className="absolute inset-0 bg-gradient-to-b from-transparent to-black/80 z-10" />
                <Image
                  src={album.coverArt}
                  alt={album.title}
                  width={400}
                  height={200}
                  className="w-full h-32 sm:h-40 object-cover"
                  unoptimized={album.coverArt.includes('doerfelverse.com') && album.coverArt.toLowerCase().includes('.png')}
                />
                <button
                  onClick={closeAlbumBoost}
                  className="absolute top-4 right-4 z-20 p-2 bg-black/50 hover:bg-black/70 rounded-full transition-colors backdrop-blur-sm touch-manipulation min-w-[44px] min-h-[44px] flex items-center justify-center"
                  aria-label="Close"
                >
                  <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
                <div className="absolute bottom-4 left-6 right-6 z-20">
                  <h3 className="text-xl sm:text-2xl font-bold text-white mb-1">{album.title}</h3>
                  <p className="text-sm sm:text-base text-gray-200">{album.artist}</p>
                </div>
              </div>
              
              <div className="p-6 space-y-4 overflow-y-auto max-h-[calc(85vh-8rem)] sm:max-h-[calc(90vh-10rem)]">
                {/* Amount Input */}
                <div>
                  <label htmlFor="album-boost-amount" className="text-gray-400 text-sm font-medium">Amount</label>
                  <div className="flex items-center gap-3 mt-2">
                    <input
                      id="album-boost-amount"
                      type="number"
                      value={boostAmount}
                      onChange={(e) => setBoostAmount(Math.max(1, parseInt(e.target.value) || 1))}
                      className="flex-1 px-4 py-3 bg-gray-800/50 border border-gray-700 text-white rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                      placeholder="Enter amount"
                      min="1"
                    />
                    <span className="text-gray-400 font-medium">sats</span>
                  </div>
                </div>
                
                {/* Sender Name */}
                <div>
                  <label htmlFor="album-boost-name" className="text-gray-400 text-sm font-medium">Your Name (Optional)</label>
                  <input
                    id="album-boost-name"
                    type="text"
                    value={senderName}
                    onChange={(e) => {
                      setSenderName(e.target.value);
                      if (e.target.value.trim()) {
                        safeLocalStorage.setItem('boost-sender-name', e.target.value.trim());
                      }
                    }}
                    className="w-full mt-2 px-4 py-3 bg-gray-800/50 border border-gray-700 text-white rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                    placeholder="Anonymous"
                    maxLength={50}
                  />
                </div>

                {/* Boostagram Message */}
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <label htmlFor="album-boost-message" className="text-gray-400 text-sm font-medium">Message (Optional)</label>
                    <span className="text-gray-500 text-xs">{boostMessage.length}/250</span>
                  </div>
                  <textarea
                    id="album-boost-message"
                    value={boostMessage}
                    onChange={(e) => setBoostMessage(e.target.value)}
                    className="w-full px-4 py-3 bg-gray-800/50 border border-gray-700 text-white rounded-xl text-base resize-none focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                    placeholder="Share your thoughts..."
                    maxLength={250}
                    rows={3}
                  />
                </div>

                {/* Show Splits Button */}
                <div className="mt-4">
                  <button
                    onClick={() => setShowAlbumSplits(!showAlbumSplits)}
                    aria-expanded={showAlbumSplits}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-gray-800/50 hover:bg-gray-700/50 border border-gray-700 text-gray-300 rounded-xl text-sm font-medium transition-colors"
                  >
                    <Info className="w-4 h-4" />
                    <span>{showAlbumSplits ? 'Hide' : 'Show'} Payment Splits</span>
                  </button>
                  
                  {showAlbumSplits && (() => {
                    const recipients = albumRecipientsFor(album) || [];
                    
                    if (recipients.length === 0) {
                      return (
                        <div className="mt-3 p-3 bg-gray-800/30 rounded-lg text-sm text-gray-400">
                          No payment splits configured
                        </div>
                      );
                    }
                    
                    const totalSplit = recipients.reduce((sum: number, r: any) => sum + (r.split || 0), 0);
                    
                    // Sort recipients by split (largest to smallest)
                    const sortedRecipients = [...recipients].sort((a: any, b: any) => (b.split || 0) - (a.split || 0));
                    
                    return (
                      <div className="mt-3 p-4 bg-gray-800/30 rounded-lg border border-gray-700">
                        <div className="text-sm font-medium text-gray-300 mb-3">
                          Payment will be split among {recipients.length} recipient{recipients.length !== 1 ? 's' : ''}:
                        </div>
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {sortedRecipients.map((recipient: any, index: number) => {
                            const percentage = totalSplit > 0 ? ((recipient.split / totalSplit) * 100).toFixed(1) : '0';
                            const amount = Math.floor((boostAmount * recipient.split) / totalSplit);
                            return (
                              <div key={index} className="flex items-center justify-between p-2 bg-gray-900/50 rounded">
                                <div className="flex-1 min-w-0">
                                  <div className="text-sm text-white font-medium truncate">
                                    {recipient.name || `Recipient ${index + 1}`}
                                  </div>
                                  <div className="text-xs text-gray-400 truncate font-mono">
                                    {recipient.address.substring(0, 20)}...
                                  </div>
                                </div>
                                <div className="text-right ml-4">
                                  <div className="text-sm text-white font-medium">
                                    {percentage}%
                                  </div>
                                  <div className="text-xs text-gray-400">
                                    {amount} sats
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {totalSplit !== 100 && totalSplit > 0 && (
                          <div className="mt-2 text-xs text-yellow-400">
                            Note: Total split is {totalSplit}% (not 100%)
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
                
                {/* Boost Button */}
                <BitcoinConnectPayment
                  amount={boostAmount}
                  description={`Boost for ${album.title} by ${album.artist}`}
                  onSuccess={handleBoostSuccess}
                  onError={handleBoostError}
                  className="w-full !mt-6"
                  recipients={albumRecipientsFor(album)}
                  enableBoosts={true}
                  boostMetadata={{
                    title: album.title,
                    artist: album.artist,
                    album: album.title,
                    url: `https://doerfelverse.com/album/${encodeURIComponent(albumTitle)}`,
                    appName: 'ITDV App',
                    senderName: senderName?.trim() || 'Super Fan',
                    message: boostMessage?.trim() || undefined,
                    itemGuid: album.tracks?.[0]?.guid,
                    boostsAlbum: true,
                    podcastGuid: album.tracks?.[0]?.podcastGuid,
                    podcastFeedGuid: album.feedGuid,
                    feedUrl: album.feedUrl,
                    publisherGuid: album.publisherGuid,
                    publisherUrl: album.publisherUrl,
                    imageUrl: album.coverArt
                  }}
                />
              </div>
            </div>
          </Dialog>
        )}

        {/* Track Boost Modal */}
        {isLightningEnabled && showTrackBoostModal && selectedTrack && (
          <Dialog
            label={`Boost ${selectedTrack.title}`}
            onClose={closeTrackBoost}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
          >
            <div className="relative bg-gradient-to-b from-gray-900 to-black rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[85vh] sm:max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-300">
              {/* Header with Track Art */}
              <div className="relative">
                <div className="absolute inset-0 bg-gradient-to-b from-transparent to-black/80 z-10" />
                <Image
                  src={selectedTrack.image || album?.coverArt || '/placeholder-episode.jpg'}
                  alt={selectedTrack.title}
                  width={400}
                  height={200}
                  className="w-full h-32 sm:h-40 object-cover"
                />
                <button
                  onClick={closeTrackBoost}
                  className="absolute top-4 right-4 z-20 p-2 bg-black/50 hover:bg-black/70 rounded-full transition-colors backdrop-blur-sm touch-manipulation min-w-[44px] min-h-[44px] flex items-center justify-center"
                  aria-label="Close"
                >
                  <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
                <div className="absolute bottom-4 left-6 right-6 z-20">
                  <h3 className="text-xl sm:text-2xl font-bold text-white mb-1">{selectedTrack.title}</h3>
                  <p className="text-sm sm:text-base text-gray-200">{album?.artist}</p>
                </div>
              </div>
              
              <div className="p-6 space-y-4 overflow-y-auto max-h-[calc(85vh-8rem)] sm:max-h-[calc(90vh-10rem)]">
                {/* Amount Input */}
                <div>
                  <label htmlFor="track-boost-amount" className="text-gray-400 text-sm font-medium">Amount</label>
                  <div className="flex items-center gap-3 mt-2">
                    <input
                      id="track-boost-amount"
                      type="number"
                      value={trackBoostAmount}
                      onChange={(e) => setTrackBoostAmount(Math.max(1, parseInt(e.target.value) || 1))}
                      className="flex-1 px-4 py-3 bg-gray-800/50 border border-gray-700 text-white rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                      placeholder="Enter amount"
                      min="1"
                    />
                    <span className="text-gray-400 font-medium">sats</span>
                  </div>
                </div>
                
                {/* Sender Name */}
                <div>
                  <label htmlFor="track-boost-name" className="text-gray-400 text-sm font-medium">Your Name (Optional)</label>
                  <input
                    id="track-boost-name"
                    type="text"
                    value={senderName}
                    onChange={(e) => {
                      setSenderName(e.target.value);
                      if (e.target.value.trim()) {
                        safeLocalStorage.setItem('boost-sender-name', e.target.value.trim());
                      }
                    }}
                    className="w-full mt-2 px-4 py-3 bg-gray-800/50 border border-gray-700 text-white rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                    placeholder="Anonymous"
                    maxLength={50}
                  />
                </div>

                {/* Boostagram Message */}
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <label htmlFor="track-boost-message" className="text-gray-400 text-sm font-medium">Message (Optional)</label>
                    <span className="text-gray-500 text-xs">{trackBoostMessage.length}/250</span>
                  </div>
                  <textarea
                    id="track-boost-message"
                    value={trackBoostMessage}
                    onChange={(e) => setTrackBoostMessage(e.target.value)}
                    className="w-full px-4 py-3 bg-gray-800/50 border border-gray-700 text-white rounded-xl text-base resize-none focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                    placeholder="Share your thoughts..."
                    maxLength={250}
                    rows={3}
                  />
                </div>

                {/* Show Splits Button */}
                <div className="mt-4">
                  <button
                    onClick={() => setShowTrackSplits(!showTrackSplits)}
                    aria-expanded={showTrackSplits}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-gray-800/50 hover:bg-gray-700/50 border border-gray-700 text-gray-300 rounded-xl text-sm font-medium transition-colors"
                  >
                    <Info className="w-4 h-4" />
                    <span>{showTrackSplits ? 'Hide' : 'Show'} Payment Splits</span>
                  </button>
                  
                  {showTrackSplits && (() => {
                    const recipients = getTrackPaymentRecipients(selectedTrack) || [];
                    
                    if (recipients.length === 0) {
                      return (
                        <div className="mt-3 p-3 bg-gray-800/30 rounded-lg text-sm text-gray-400">
                          No payment splits configured
                        </div>
                      );
                    }
                    
                    const totalSplit = recipients.reduce((sum: number, r: any) => sum + (r.split || 0), 0);
                    
                    // Sort recipients by split (largest to smallest)
                    const sortedRecipients = [...recipients].sort((a: any, b: any) => (b.split || 0) - (a.split || 0));
                    
                    return (
                      <div className="mt-3 p-4 bg-gray-800/30 rounded-lg border border-gray-700">
                        <div className="text-sm font-medium text-gray-300 mb-3">
                          Payment will be split among {recipients.length} recipient{recipients.length !== 1 ? 's' : ''}:
                        </div>
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {sortedRecipients.map((recipient: any, index: number) => {
                            const percentage = totalSplit > 0 ? ((recipient.split / totalSplit) * 100).toFixed(1) : '0';
                            const amount = Math.floor((trackBoostAmount * recipient.split) / totalSplit);
                            return (
                              <div key={index} className="flex items-center justify-between p-2 bg-gray-900/50 rounded">
                                <div className="flex-1 min-w-0">
                                  <div className="text-sm text-white font-medium truncate">
                                    {recipient.name || `Recipient ${index + 1}`}
                                  </div>
                                  <div className="text-xs text-gray-400 truncate font-mono">
                                    {recipient.address.substring(0, 20)}...
                                  </div>
                                </div>
                                <div className="text-right ml-4">
                                  <div className="text-sm text-white font-medium">
                                    {percentage}%
                                  </div>
                                  <div className="text-xs text-gray-400">
                                    {amount} sats
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {totalSplit !== 100 && totalSplit > 0 && (
                          <div className="mt-2 text-xs text-yellow-400">
                            Note: Total split is {totalSplit}% (not 100%)
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
                
                {/* Boost Button */}
                <BitcoinConnectPayment
                  amount={trackBoostAmount}
                  description={`Boost for "${noteTitle(selectedTrack.title)}" by ${album?.artist}`}
                  onSuccess={(response) => {
                    handleBoostSuccess(response);
                    setShowTrackBoostModal(false);
                    setSelectedTrack(null);
                    setTrackBoostMessage('');
                  }}
                  onError={handleBoostError}
                  className="w-full !mt-6"
                  recipients={getTrackPaymentRecipients(selectedTrack)}
                  enableBoosts={true}
                  boostMetadata={{
                    title: selectedTrack.title,
                    artist: album?.artist || 'Unknown Artist',
                    album: album?.title || 'Unknown Album',
                    episode: selectedTrack.title,
                    url: `https://doerfelverse.com/album/${encodeURIComponent(albumTitle)}`,
                    appName: 'ITDV App',
                    senderName: senderName?.trim() || undefined,
                    message: trackBoostMessage?.trim() || undefined,
                    // Include RSS podcast GUIDs for proper Nostr tagging
                    itemGuid: selectedTrack.guid,
                    podcastGuid: selectedTrack.podcastGuid,
                    podcastFeedGuid: album?.feedGuid,
                    feedUrl: album?.feedUrl,
                    publisherGuid: album?.publisherGuid,
                    publisherUrl: album?.publisherUrl,
                    imageUrl: selectedTrack.imageUrl || album?.coverArt
                  }}
                />
              </div>
            </div>
          </Dialog>
        )}

        {/* Bottom spacing for audio player */}
        <div className="h-24" />
      </div>
      
      {/* Performance Monitor (development only) */}
      <PerformanceMonitor />
    </div>
  );
}