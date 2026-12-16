import type { EngineLiveTelemetry } from '../engine/AudioEngine';

type TelemetryListener = (live: EngineLiveTelemetry) => void;

/**
 * Coalesces high-frequency live telemetry events from AudioEngine into at most
 * one UI delivery per animation frame, and pauses visual updates while the
 * browser tab is hidden (`document.hidden === true`).
 *
 * AudioEngine itself remains 100% synchronous for discrete transport/state
 * subscribers and unit tests that subscribe to `engine.subscribeLiveTelemetry`.
 */
export function createUiLiveTelemetrySubscriber(
  rawSubscribe: (cb: TelemetryListener) => () => void
): (cb: TelemetryListener) => () => void {
  const listeners = new Set<TelemetryListener>();
  let rawUnsub: (() => void) | null = null;
  let rafId: number | null = null;
  let pendingPayload: EngineLiveTelemetry | null = null;
  let visibilityAttached = false;

  const isDocHidden = (): boolean =>
    typeof document !== 'undefined' && document.hidden === true;

  const flushPending = () => {
    rafId = null;
    if (isDocHidden()) return;
    const payload = pendingPayload;
    if (!payload) return;
    pendingPayload = null;
    for (const listener of listeners) {
      listener(payload);
    }
  };

  const scheduleFlush = () => {
    if (rafId !== null || isDocHidden()) return;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(flushPending);
    } else {
      flushPending();
    }
  };

  const handleVisibilityChange = () => {
    if (!isDocHidden() && pendingPayload) {
      scheduleFlush();
    }
  };

  const ensureSubscribed = () => {
    if (!rawUnsub) {
      rawUnsub = rawSubscribe((live) => {
        pendingPayload = live;
        scheduleFlush();
      });
    }
    if (!visibilityAttached && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      visibilityAttached = true;
    }
  };

  const cleanupIfIdle = () => {
    if (listeners.size > 0) return;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingPayload = null;
    if (rawUnsub) {
      rawUnsub();
      rawUnsub = null;
    }
    if (visibilityAttached && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      visibilityAttached = false;
    }
  };

  return (cb: TelemetryListener) => {
    listeners.add(cb);
    ensureSubscribed();
    return () => {
      listeners.delete(cb);
      cleanupIfIdle();
    };
  };
}
