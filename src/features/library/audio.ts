import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import * as ipc from '../../ipc';
import { explain } from '../../lib/words';
import { measure } from './files';
import { blank, type Details, toPeaks } from './model';

// ---- Playing -------------------------------------------------------------
// One recording plays at a time, and every view of it shows the same position.

interface Playing {
  id: string | null;
  on: boolean;
  at: number;
  failed: boolean;
}
let state: Playing = { id: null, on: false, at: 0, failed: false };
const listeners = new Set<() => void>();
const put = (change: Partial<Playing>) => {
  state = { ...state, ...change };
  for (const tell of listeners) tell();
};

let player: HTMLAudioElement | null = null;
/** Resolves once the sound of the current recording is loaded. */
let ready: Promise<void> = Promise.resolve();

function getPlayer() {
  if (player) return player;
  const audio = new Audio();
  const tick = () => {
    if (audio.paused) return;
    put({ at: audio.currentTime });
    requestAnimationFrame(tick);
  };
  audio.onplay = () => {
    put({ on: true, failed: false });
    tick();
  };
  audio.onpause = () => put({ on: false });
  audio.onended = () => {
    audio.currentTime = 0;
    put({ on: false, at: 0 });
  };
  audio.onerror = () => {
    if (state.id) put({ on: false, failed: true });
  };
  player = audio;
  return audio;
}

type OnMeasured = (id: string, found: { seconds: number; peaks: number[] }) => void;

function use(item: ipc.LibraryItem, onMeasured: OnMeasured) {
  if (state.id === item.id && !state.failed) return;
  stopAudio();
  const audio = getPlayer();
  put({ id: item.id, at: 0, failed: false });
  ready = ipc.libraryFile(item.id).then(
    async sound => {
      if (state.id !== item.id) return;
      audio.src = URL.createObjectURL(
        new Blob([sound], { type: MIME[item.file?.split('.').pop()?.toLowerCase() ?? ''] ?? '' }),
      );
      if (item.seconds !== null) return;
      const found = await measure(sound);
      if (found) onMeasured(item.id, found);
    },
    () => {
      if (state.id === item.id) put({ failed: true });
    },
  );
}
const MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

/** Stops what is playing, or only the recording with this ID. */
export function stopAudio(id?: string) {
  if (!player || !state.id || (id && state.id !== id)) return;
  player.pause();
  URL.revokeObjectURL(player.src);
  put({ id: null, on: false, at: 0 });
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => listeners.delete(tell);
};

export function usePlayer(item: ipc.LibraryItem, onMeasured: OnMeasured) {
  const s = useSyncExternalStore(subscribe, () => state);
  const mine = s.id === item.id;
  return {
    on: mine && s.on,
    at: mine ? s.at : 0,
    failed: mine && s.failed,
    toggle: async () => {
      use(item, onMeasured);
      const audio = getPlayer();
      if (!audio.paused) return audio.pause();
      await ready;
      // Another one may have been started while this one loaded.
      if (state.id === item.id && !state.failed) await audio.play().catch(() => put({ on: false, failed: true }));
    },
    seek: async (to: number) => {
      use(item, onMeasured);
      put({ at: to });
      await ready;
      if (state.id === item.id) getPlayer().currentTime = to;
    },
  };
}

// ---- Recording -----------------------------------------------------------

/**
 * The first one the web view can make is used. WebM comes first, because newer versions say they
 * can make MP4 but leave it empty. Older ones, such as on Ubuntu 22.04, can't make WebM.
 */
const FORMATS: { format: ipc.SoundFormat; mimeType: string }[] = [
  { format: 'webm', mimeType: 'audio/webm;codecs=opus' },
  { format: 'mp4', mimeType: 'audio/mp4;codecs=opus' },
];
const SAVE_EVERY_MS = 1000;
const LEVEL_EVERY_MS = 80;

/** Sound goes to the disk every second, so a crash or an empty battery loses a moment at most. */
export function useRecorder(onSaved: (item: ipc.LibraryItem) => void) {
  const [live, setLive] = useState<{ seconds: number; levels: number[] } | null>(null);
  const [error, setError] = useState('');
  const saved = useRef(onSaved);
  saved.current = onSaved;
  const session = useRef<{ stop: (keep: boolean) => void } | null>(null);
  const starting = useRef(false);
  const mounted = useRef(true);

  const start = useCallback(async (title: string, topic: string | null) => {
    if (session.current || starting.current) return;
    setError('');
    const made = FORMATS.find(({ mimeType }) => MediaRecorder.isTypeSupported(mimeType));
    if (!made) return setError('Quasar can’t record here, because the system can’t write sound as Opus.');
    starting.current = true;
    stopAudio();
    let stream: MediaStream;
    try {
      await ipc.startRecording(title, made.format);
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      ipc.discardRecording().catch(() => {});
      setError(cause instanceof DOMException ? 'No microphone found. Connect one, then try again.' : explain(cause));
      return;
    } finally {
      starting.current = false;
    }
    const release = () => {
      for (const track of stream.getTracks()) track.stop();
    };
    if (!mounted.current) {
      release();
      ipc.discardRecording().catch(() => {});
      return;
    }

    const recorder = new MediaRecorder(stream, { mimeType: made.mimeType, audioBitsPerSecond: 32_000 });
    const context = new AudioContext();
    const meter = context.createAnalyser();
    meter.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(meter);
    const wave = new Float32Array(meter.fftSize);
    const levels: number[] = [];
    const began = performance.now();
    const seconds = () => (performance.now() - began) / 1000;
    let [keep, length] = [true, 0];
    // In order, or the file would be scrambled.
    let writing: Promise<void> = Promise.resolve();
    const timer = setInterval(() => {
      meter.getFloatTimeDomainData(wave);
      levels.push(Math.min(1, wave.reduce((top, v) => Math.max(top, Math.abs(v)), 0) * 1.6));
      setLive({ seconds: seconds(), levels: levels.slice(-40) });
    }, LEVEL_EVERY_MS);
    const stop = (wanted: boolean) => {
      if (recorder.state === 'inactive') return;
      keep = wanted;
      length = seconds();
      recorder.stop();
    };
    recorder.ondataavailable = e => {
      // The last piece still arrives after a discard.
      if (!e.data.size || !keep) return;
      writing = writing.then(async () => ipc.continueRecording(new Uint8Array(await e.data.arrayBuffer())));
      writing.catch(cause => {
        if (!keep) return;
        setError(`The recording stopped. ${explain(cause)}`);
        stop(true);
      });
    };
    recorder.onstop = async () => {
      clearInterval(timer);
      release();
      void context.close();
      setLive(null);
      await writing.catch(() => {});
      if (!keep) {
        await ipc.discardRecording().catch(() => {});
        session.current = null;
        return;
      }
      const details: Details = { ...blank('recording', title), topic, seconds: length, peaks: toPeaks(levels) };
      try {
        saved.current(await ipc.finishRecording(details));
      } catch {
        setError('Nothing was recorded. Check that your microphone isn’t muted, then try again.');
      } finally {
        // Only now, or a new recording could take the place of this one while it is written.
        session.current = null;
      }
    };
    // The microphone can be unplugged in the middle. Keep what there is.
    const [track] = stream.getAudioTracks();
    if (track) track.onended = () => stop(true);
    session.current = { stop };
    recorder.start(SAVE_EVERY_MS);
    setLive({ seconds: 0, levels: [] });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      session.current?.stop(true);
    };
  }, []);
  const stop = useCallback((keep: boolean) => session.current?.stop(keep), []);
  return { live, error, start, stop };
}
