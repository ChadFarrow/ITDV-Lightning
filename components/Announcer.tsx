'use client';

import { useEffect, useState } from 'react';
import { useAudio } from '@/contexts/AudioContext';
import { useVideo } from '@/contexts/VideoContext';
import { announce, ANNOUNCE_EVENT } from '@/lib/announce';

// The one live region of the player. It is always on the page: a screen reader does not read a region that
// comes together with its text. It says a new song or video once, and a song that cannot play. It never
// says the time: the seek slider has that.
export default function Announcer() {
  const [message, setMessage] = useState({ id: 0, text: '' });
  const { currentTrack } = useAudio();
  const { currentVideo } = useVideo();

  useEffect(() => {
    const onAnnounce = (e: Event) => setMessage((last) => ({ id: last.id + 1, text: (e as CustomEvent<string>).detail }));
    window.addEventListener(ANNOUNCE_EVENT, onAnnounce);
    return () => window.removeEventListener(ANNOUNCE_EVENT, onAnnounce);
  }, []);

  // Strings and not the objects, which a page can make again for the same song
  const by = (artist?: string) => (artist ? ` by ${artist}` : '');
  const track = currentTrack && `Track: ${currentTrack.title}${by(currentTrack.artist)}`;
  const video = currentVideo && `Video: ${currentVideo.title}${by(currentVideo.artist)}`;
  useEffect(() => { if (track) announce(track); }, [track]);
  useEffect(() => { if (video) announce(video); }, [video]);

  return (
    <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-behind-dialog="keep">
      {/* A new element for each message, so that the same text is said again after a second try */}
      <span key={message.id}>{message.text}</span>
    </p>
  );
}
