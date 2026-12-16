import { useCallback, useEffect, useRef } from 'react';
import type { AudioEngine } from '../engine/AudioEngine';

export type ChannelInputSignalSubscriber = (
  channelIndex: number,
  cb: (level: number) => void
) => () => void;

const MAX_CHANNELS = 6;
const SIGNAL_PRESENT_THRESHOLD = 0.008;
const LEVEL_QUANTUM = 0.005;

function quantizeSignalLevel(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0.0005) return 0;
  return Math.round(raw / LEVEL_QUANTUM) * LEVEL_QUANTUM;
}

/**
 * Isolates live pre-fader input signal polling (AnalyserNode / live DSP input fallback)
 * into an external per-channel subscription store so root <App /> never re-renders at 10 Hz.
 */
export function useInputSignalFeed(
  engine: AudioEngine,
  active: boolean
): {
  subscribeChannelInputSignal: ChannelInputSignalSubscriber;
  getChannelInputSignalLevel: (channelIndex: number) => number;
} {
  const levelsRef = useRef<number[]>([0, 0, 0, 0, 0, 0]);
  const listenersRef = useRef<Array<Set<(level: number) => void>>>(
    Array.from({ length: MAX_CHANNELS }, () => new Set())
  );

  const publishLevels = useCallback((nextRaw: readonly number[]) => {
    const levels = levelsRef.current;
    for (let i = 0; i < MAX_CHANNELS; i++) {
      const next = quantizeSignalLevel(nextRaw[i] ?? 0);
      const prev = levels[i] ?? 0;
      const prevPresent = prev > SIGNAL_PRESENT_THRESHOLD;
      const nextPresent = next > SIGNAL_PRESENT_THRESHOLD;
      if (prev === next && prevPresent === nextPresent) continue;
      levels[i] = next;
      const subs = listenersRef.current[i];
      if (subs && subs.size > 0) {
        subs.forEach((cb) => cb(next));
      }
    }
  }, []);

  useEffect(() => {
    if (!active) {
      publishLevels([0, 0, 0, 0, 0, 0]);
      return;
    }

    const sampleNow = () => {
      publishLevels(engine.getChannelInputSignalLevels());
    };

    sampleNow();
    const timer = window.setInterval(sampleNow, 100);
    return () => window.clearInterval(timer);
  }, [active, engine, publishLevels]);

  const subscribeChannelInputSignal = useCallback<ChannelInputSignalSubscriber>(
    (channelIndex, cb) => {
      if (channelIndex < 0 || channelIndex >= MAX_CHANNELS) {
        return () => {};
      }
      const set = listenersRef.current[channelIndex];
      set.add(cb);
      cb(levelsRef.current[channelIndex] ?? 0);
      return () => {
        set.delete(cb);
      };
    },
    []
  );

  const getChannelInputSignalLevel = useCallback(
    (channelIndex: number) => levelsRef.current[channelIndex] ?? 0,
    []
  );

  return { subscribeChannelInputSignal, getChannelInputSignalLevel };
}
