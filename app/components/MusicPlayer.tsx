'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  getMusicState,
  getServerMusicState,
  initMusic,
  stopMusic,
  subscribeMusic,
} from '@/app/lib/music';
import styles from './MusicPlayer.module.css';

/**
 * The single Spotify embed. It is never moved in the DOM (moving an iframe
 * reloads it); only its position changes with the music mode. Spotify
 * requires the player to stay visible while it plays. It lives in the layout
 * so a song carries on from the home page into a post.
 */
export default function MusicPlayer() {
  const embedRef = useRef<HTMLDivElement>(null);
  const music = useSyncExternalStore(subscribeMusic, getMusicState, getServerMusicState);

  // Only the home page starts music, so posts opened directly skip the download.
  const isHome = usePathname() === '/';
  useEffect(() => {
    if (isHome && embedRef.current) initMusic(embedRef.current);
  }, [isHome]);

  const visible = music.mode !== 'hidden' && music.status !== 'off';

  return (
    <div
      className={`${styles.card} ${styles[music.mode === 'hidden' ? 'docked' : music.mode]} ${visible ? styles.visible : ''}`}
      data-music-card
      aria-hidden={!visible}
      inert={!visible}
    >
      {music.status === 'blocked' && (
        <p className={styles.prompt}>
          <span aria-hidden>♪</span>{' '}
          Tap ▶ on the player to start the music
        </p>
      )}
      <div className={styles.frame}>
        <div ref={embedRef} className={styles.embed} />
        {music.mode === 'docked' && (
          <button type="button" className={styles.close} onClick={stopMusic} aria-label="Stop music">
            ×
          </button>
        )}
      </div>
    </div>
  );
}
