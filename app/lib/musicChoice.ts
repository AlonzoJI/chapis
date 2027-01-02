// The visitor's answer to "want some music while you look around?", kept for the
// browser session.

import { setMuted } from './music';

type MusicChoice = 'unanswered' | 'yes' | 'no';

const KEY = 'chapis_music_choice_v1';
/** Fallback for when sessionStorage is blocked. */
let answeredThisLoad: MusicChoice = 'unanswered';

function getMusicChoice(): MusicChoice {
  try {
    const stored = sessionStorage.getItem(KEY);
    if (stored === 'yes' || stored === 'no') return stored;
  } catch {
    // Blocked storage: fall through to this page load's answer.
  }
  return answeredThisLoad;
}

/** Saves the answer and mutes or unmutes the idle gallery to match. */
export function setMusicChoice(choice: 'yes' | 'no') {
  answeredThisLoad = choice;
  try {
    sessionStorage.setItem(KEY, choice);
  } catch {
    // Blocked storage: answeredThisLoad keeps it until the page reloads.
  }
  setMuted(choice === 'no');
}

/** On load, a "no" from earlier in the session keeps the idle gallery muted. */
export function applyStoredMusicChoice() {
  if (getMusicChoice() === 'no') setMuted(true);
}

/** The gallery's mute button: flips the saved answer so it sticks for the session. */
export function toggleMusicChoice() {
  setMusicChoice(getMusicChoice() === 'no' ? 'yes' : 'no');
}
