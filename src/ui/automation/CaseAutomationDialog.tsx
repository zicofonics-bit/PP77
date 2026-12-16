import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  AutomationChannelConfig,
  AutomationLane,
  AutomationMode,
  AutomationSegmentClipboard,
  AutomationTargetKey,
  CaseAutomationState,
  checkAutomationSegmentCompatibility,
  cloneCaseAutomationState,
  copyAutomationSegment,
  DEFAULT_TOUCH_RETURN_SECONDS,
  deleteAutomationSegment,
  describeAutomationTarget,
  duplicateAutomationLane,
  evaluateAutomationLaneAt,
  extractCurrentTargetValueFromSession,
  getEffectiveAutomationMode,
  listAutomatableTargetsForSession,
  moveAutomationPoint,
  parseChannelNumberFromTarget,
  pasteAutomationSegment,
  upsertAutomationPoint,
} from '../../session/CaseAutomation';
import type { Tascam244Session } from '../../session/Session';

interface CaseAutomationDialogProps {
  open: boolean;
  automation: CaseAutomationState;
  session: Tascam244Session;
  cassette: CassetteState;
  hardwareConfig: PortastudioHardwareConfig;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  getAudioClockPositionMeters?: () => number;
  onClose: () => void;
  onSetAutomationEnabled: (enabled: boolean) => void;
  onSetAutomationMode: (mode: AutomationMode) => void;
  onSetTouchReturnSeconds?: (seconds: number) => void;
  onSetChannelConfig?: (
    channelNumber: number,
    patch: { enabled?: boolean; mode?: 'inherit' | AutomationMode }
  ) => void;
  onSetAutomationTouch: (target: AutomationTargetKey, touched: boolean) => void;
  onUpsertAutomationPoint: (
    target: AutomationTargetKey,
    positionMeters: number,
    value: number
  ) => void;
  onRemoveAutomationPoint: (target: AutomationTargetKey, pointId: string) => void;
  onClearAutomationLane: (target: AutomationTargetKey) => void;
  onSetAutomationLaneConfig: (
    target: AutomationTargetKey,
    patch: { bypassed?: boolean; mode?: 'inherit' | AutomationMode }
  ) => void;
  onReplaceAutomationState?: (nextState: CaseAutomationState) => void;
}

type CategoryFilter = 'all' | 'channel' | 'monmix' | 'return' | 'master' | 'fx';
type EditorToolMode = 'edit' | 'select-region';

const MODES: readonly { id: AutomationMode; label: string }[] = [
  { id: 'off', label: 'OFF' },
  { id: 'read', label: 'READ' },
  { id: 'write', label: 'WRITE' },
  { id: 'touch', label: 'TOUCH' },
  { id: 'latch', label: 'LATCH' },
];

const OVERLAY_COLORS = ['#38bdf8', '#34d399', '#f472b6', '#a78bfa'] as const;

const SNAP_OPTIONS_SEC: readonly { label: string; seconds: number }[] = [
  { label: 'Libre', seconds: 0 },
  { label: '0.10 s', seconds: 0.1 },
  { label: '0.25 s', seconds: 0.25 },
  { label: '0.50 s', seconds: 0.5 },
  { label: '1.00 s', seconds: 1.0 },
];

export const CaseAutomationDialog: React.FC<CaseAutomationDialogProps> = ({
  open,
  automation,
  session,
  cassette,
  hardwareConfig,
  subscribeLiveTelemetry,
  getAudioClockPositionMeters,
  onClose,
  onSetAutomationEnabled,
  onSetAutomationMode,
  onSetTouchReturnSeconds,
  onSetChannelConfig,
  onSetAutomationTouch,
  onUpsertAutomationPoint,
  onRemoveAutomationPoint,
  onClearAutomationLane,
  onSetAutomationLaneConfig,
  onReplaceAutomationState,
}) => {
  const [selectedTarget, setSelectedTarget] = useState<AutomationTargetKey>('ch:1:fader');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [onlyAutomated, setOnlyAutomated] = useState<boolean>(false);
  const [livePosMeters, setLivePosMeters] = useState<number>(session.transport.positionMeters);
  const [liveTransportState, setLiveTransportState] = useState(session.transport.state);

  // Visual editor tools, zoom, pan, snap & selection
  const [toolMode, setToolMode] = useState<EditorToolMode>('edit');
  const [snapSeconds, setSnapSeconds] = useState<number>(0);
  const [zoomH, setZoomH] = useState<number>(1);
  const [zoomV, setZoomV] = useState<number>(1);
  const [panMeters, setPanMeters] = useState<number>(0);
  const [followPlayhead, setFollowPlayhead] = useState<boolean>(false);

  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    pointId: string;
    positionMeters: number;
    value: number;
  } | null>(null);

  // Time-region selection & clipboard
  const [regionRange, setRegionRange] = useState<{ startMeters: number; endMeters: number } | null>(
    null
  );
  const [clipboard, setClipboard] = useState<AutomationSegmentClipboard | null>(null);
  const [overlayTargets, setOverlayTargets] = useState<AutomationTargetKey[]>([]);
  const [dupDestTarget, setDupDestTarget] = useState<AutomationTargetKey>('ch:2:fader');
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [pointPosDraft, setPointPosDraft] = useState<string>('');
  const [pointTimeDraft, setPointTimeDraft] = useState<string>('');
  const [pointValDraft, setPointValDraft] = useState<string>('');

  // Undo / Redo stacks
  const [undoStack, setUndoStack] = useState<CaseAutomationState[]>([]);
  const [redoStack, setRedoStack] = useState<CaseAutomationState[]>([]);

  const svgRef = useRef<SVGSVGElement>(null);
  const dragSvgRectRef = useRef<DOMRect | null>(null);
  const draggingPointRef = useRef<{
    pointId: string;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const regionDragRef = useRef<{ anchorMeters: number } | null>(null);
  const suppressNextSvgClickRef = useRef<boolean>(false);
  const automationRef = useRef(automation);
  automationRef.current = automation;

  useEffect(() => {
    setLivePosMeters(session.transport.positionMeters);
    setLiveTransportState(session.transport.state);
  }, [session.transport.positionMeters, session.transport.state]);

  useEffect(() => {
    if (!open || !subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextState = live.transport.state;
      setLiveTransportState((prev) => (prev === nextState ? prev : nextState));
      const isRollingWithClock =
        Boolean(getAudioClockPositionMeters) &&
        (nextState === 'PLAY' || nextState === 'RECORD');
      if (!isRollingWithClock) {
        const pos = live.transport.positionMeters;
        setLivePosMeters((prev) => (prev === pos ? prev : pos));
      }
    });
  }, [open, subscribeLiveTelemetry, getAudioClockPositionMeters]);

  // Smooth audio-clock playhead polling when transport is rolling
  useEffect(() => {
    if (
      !open ||
      !getAudioClockPositionMeters ||
      (liveTransportState !== 'PLAY' && liveTransportState !== 'RECORD')
    ) {
      return;
    }
    let rafId = 0;
    const tick = () => {
      if (typeof document === 'undefined' || !document.hidden) {
        const m = getAudioClockPositionMeters();
        if (Number.isFinite(m)) {
          setLivePosMeters((prev) => (prev === m ? prev : m));
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [open, getAudioClockPositionMeters, liveTransportState]);

  const nominalSpeedMps = Math.max(
    0.001,
    ((session.transport.tapeSpeedIps ?? hardwareConfig.tapeSpeed.nominalSpeedIps) / 3.75) *
      0.09525
  );

  // Full authentic automatable parameter catalog for the active hardware & session
  const catalogTargets = useMemo(
    () => listAutomatableTargetsForSession(session, hardwareConfig),
    [session, hardwareConfig]
  );

  const laneByTarget = useMemo(() => {
    const map = new Map<AutomationTargetKey, AutomationLane>();
    for (const lane of automation.lanes) {
      map.set(lane.target, lane);
    }
    return map;
  }, [automation.lanes]);

  const hasMonmixCategory = useMemo(
    () => catalogTargets.some((t) => t.meta.group === 'monmix'),
    [catalogTargets]
  );

  const filteredTargets = useMemo(() => {
    return catalogTargets.filter((entry) => {
      if (categoryFilter !== 'all' && entry.meta.group !== categoryFilter) {
        return false;
      }
      if (onlyAutomated) {
        const lane = laneByTarget.get(entry.target);
        if (!lane || lane.points.length === 0) return false;
      }
      return true;
    });
  }, [catalogTargets, categoryFilter, onlyAutomated, laneByTarget]);

  // Reset filter if switching away from X-15 leaves monmix selected
  useEffect(() => {
    if (categoryFilter === 'monmix' && !hasMonmixCategory) {
      setCategoryFilter('all');
    }
  }, [categoryFilter, hasMonmixCategory]);

  // Keep selectedTarget valid across machine/channel/filter switches
  useEffect(() => {
    if (filteredTargets.length > 0 && !filteredTargets.some((x) => x.target === selectedTarget)) {
      setSelectedTarget(filteredTargets[0].target);
      setSelectedPointId(null);
      return;
    }
    if (
      filteredTargets.length === 0 &&
      catalogTargets.length > 0 &&
      !catalogTargets.some((x) => x.target === selectedTarget)
    ) {
      setSelectedTarget(catalogTargets[0].target);
      setSelectedPointId(null);
    }
  }, [filteredTargets, catalogTargets, selectedTarget]);

  // Keep duplicate destination synced to a distinct valid target
  useEffect(() => {
    if (dupDestTarget === selectedTarget || !catalogTargets.some((c) => c.target === dupDestTarget)) {
      const alt = catalogTargets.find((c) => c.target !== selectedTarget);
      if (alt) setDupDestTarget(alt.target);
    }
  }, [catalogTargets, selectedTarget, dupDestTarget]);

  // Clear undo/redo stacks when machine changes
  const activeMachineId = hardwareConfig.identity.machineId;
  useEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
    setRegionRange(null);
    setOverlayTargets([]);
    setEditorNotice(null);
  }, [activeMachineId]);

  const activeLane: AutomationLane | undefined = laneByTarget.get(selectedTarget);

  const selectedChannelNum = parseChannelNumberFromTarget(selectedTarget);
  const selectedChannelState =
    selectedChannelNum !== null ? session.mixer.channels[selectedChannelNum - 1] : undefined;

  const targetMeta = useMemo(
    () =>
      describeAutomationTarget(
        selectedTarget,
        session.universalRouting,
        hardwareConfig,
        selectedChannelState?.eqModelId ?? hardwareConfig.identity.machineId,
        selectedChannelState?.preampModelId ?? hardwareConfig.identity.machineId
      ),
    [
      selectedTarget,
      session.universalRouting,
      hardwareConfig,
      selectedChannelState?.eqModelId,
      selectedChannelState?.preampModelId,
    ]
  );

  const effectiveModeInfo = useMemo(
    () => getEffectiveAutomationMode(automation, selectedTarget, activeLane),
    [automation, selectedTarget, activeLane]
  );

  const maxRecordedMeters = useMemo(() => {
    let m = 0;
    for (const tr of session.tracks) {
      for (const r of tr.recordings) {
        if (r.endPosition > m) m = r.endPosition;
      }
    }
    for (const lane of automation.lanes) {
      for (const pt of lane.points) {
        if (pt.positionMeters > m) m = pt.positionMeters;
      }
    }
    return m;
  }, [session.tracks, automation.lanes]);

  const totalSpanMeters = Math.min(
    Math.max(1, cassette.totalLengthMeters),
    Math.max(maxRecordedMeters * 1.15, livePosMeters * 1.05, nominalSpeedMps * 22)
  );

  const viewSpanMeters = Math.max(0.15, totalSpanMeters / Math.max(1, zoomH));
  const maxPanMeters = Math.max(0, totalSpanMeters - viewSpanMeters);
  const clampedPanMeters = Math.max(0, Math.min(maxPanMeters, panMeters));

  useEffect(() => {
    if (!followPlayhead) return;
    if (livePosMeters < clampedPanMeters || livePosMeters > clampedPanMeters + viewSpanMeters) {
      setPanMeters(
        Math.max(0, Math.min(maxPanMeters, livePosMeters - viewSpanMeters * 0.25))
      );
    }
  }, [followPlayhead, livePosMeters, clampedPanMeters, viewSpanMeters, maxPanMeters]);

  const viewEndMeters = clampedPanMeters + viewSpanMeters;

  // Vertical zoom viewport around center (defaultValue or curve midpoint)
  const fullRange = Math.max(1e-6, targetMeta.max - targetMeta.min);
  const visibleValSpan = fullRange / Math.max(1, zoomV);
  const focusCenterVal = useMemo(() => {
    if (activeLane && activeLane.points.length > 0) {
      let minV = Infinity;
      let maxV = -Infinity;
      for (const p of activeLane.points) {
        if (p.value < minV) minV = p.value;
        if (p.value > maxV) maxV = p.value;
      }
      return (minV + maxV) * 0.5;
    }
    return targetMeta.defaultValue;
  }, [activeLane, targetMeta.defaultValue]);

  const viewValMin = Math.max(
    targetMeta.min,
    Math.min(targetMeta.max - visibleValSpan, focusCenterVal - visibleValSpan * 0.5)
  );
  const viewValMax = Math.min(targetMeta.max, viewValMin + visibleValSpan);

  const currentLiveValue = useMemo(
    () => extractCurrentTargetValueFromSession(selectedTarget, session, hardwareConfig),
    [selectedTarget, session, hardwareConfig]
  );

  const automatedLanes = useMemo(
    () => automation.lanes.filter((l) => l.points.length > 0),
    [automation.lanes]
  );

  const selectedPoint = useMemo(
    () => activeLane?.points.find((p) => p.id === selectedPointId) ?? null,
    [activeLane, selectedPointId]
  );

  useEffect(() => {
    if (!selectedPoint) {
      setPointPosDraft('');
      setPointTimeDraft('');
      setPointValDraft('');
      return;
    }
    setPointPosDraft(selectedPoint.positionMeters.toFixed(3));
    setPointTimeDraft((selectedPoint.positionMeters / nominalSpeedMps).toFixed(2));
    setPointValDraft(
      targetMeta.stepCurve
        ? String(Math.round(selectedPoint.value))
        : targetMeta.unit === 'Hz' || targetMeta.unit === 'ms' || targetMeta.unit === '%'
        ? String(Math.round(selectedPoint.value * 10) / 10)
        : selectedPoint.value.toFixed(3)
    );
  }, [
    selectedPoint?.id,
    selectedPoint?.positionMeters,
    selectedPoint?.value,
    nominalSpeedMps,
    targetMeta.stepCurve,
    targetMeta.unit,
  ]);

  const autoHardwareCtx = useMemo(
    () => ({
      routingConfig: session.universalRouting,
      hardwareConfig,
      session,
    }),
    [session, hardwareConfig]
  );

  const pasteCompatibility = useMemo(() => {
    if (!clipboard) return { compatible: true as const };
    return checkAutomationSegmentCompatibility(
      clipboard.sourceTarget,
      selectedTarget,
      autoHardwareCtx
    );
  }, [clipboard, selectedTarget, autoHardwareCtx]);

  const dupCompatibility = useMemo(() => {
    if (!activeLane || dupDestTarget === selectedTarget) return { compatible: true as const };
    return checkAutomationSegmentCompatibility(selectedTarget, dupDestTarget, autoHardwareCtx);
  }, [activeLane, selectedTarget, dupDestTarget, autoHardwareCtx]);

  const applyWithUndo = useCallback(
    (mutator: (prev: CaseAutomationState) => CaseAutomationState, notice?: string) => {
      const prev = automationRef.current;
      const next = mutator(prev);
      if (next === prev) return;
      if (onReplaceAutomationState) {
        setUndoStack((s) => [...s.slice(-39), cloneCaseAutomationState(prev)]);
        setRedoStack([]);
        onReplaceAutomationState(next);
        if (notice) setEditorNotice(notice);
      }
    },
    [onReplaceAutomationState]
  );

  const handleUndo = useCallback(() => {
    if (!onReplaceAutomationState || undoStack.length === 0) return;
    const prevState = undoStack[undoStack.length - 1];
    const current = cloneCaseAutomationState(automationRef.current);
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r.slice(-39), current]);
    onReplaceAutomationState(prevState);
    setEditorNotice('Cambio deshecho.');
  }, [onReplaceAutomationState, undoStack]);

  const handleRedo = useCallback(() => {
    if (!onReplaceAutomationState || redoStack.length === 0) return;
    const nextState = redoStack[redoStack.length - 1];
    const current = cloneCaseAutomationState(automationRef.current);
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s.slice(-39), current]);
    onReplaceAutomationState(nextState);
    setEditorNotice('Cambio reincorporado.');
  }, [onReplaceAutomationState, redoStack]);

  // Window drag listeners for smooth breakpoint dragging & region selection
  const snapMetersValue = snapSeconds > 0 ? snapSeconds * nominalSpeedMps : 0;
  const quantizeMeters = useCallback(
    (m: number) => {
      const clamped = Math.max(0, Math.min(totalSpanMeters, m));
      if (snapMetersValue <= 0) return clamped;
      return Math.max(0, Math.min(totalSpanMeters, Math.round(clamped / snapMetersValue) * snapMetersValue));
    },
    [totalSpanMeters, snapMetersValue]
  );

  const clientToCurveCoords = useCallback(
    (clientX: number, clientY: number): { posMeters: number; val: number } | null => {
      const el = svgRef.current;
      if (!el) return null;
      const rect = dragSvgRectRef.current ?? el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const svgW = 680;
      const svgH = 190;
      const padX = 12;
      const padY = 12;
      const xInView = ((clientX - rect.left) / rect.width) * svgW;
      const yInView = ((clientY - rect.top) / rect.height) * svgH;
      const relX = Math.max(0, Math.min(1, (xInView - padX) / (svgW - padX * 2)));
      const relY = Math.max(0, Math.min(1, (yInView - padY) / (svgH - padY * 2)));
      const rawMeters = clampedPanMeters + relX * viewSpanMeters;
      const posMeters = quantizeMeters(rawMeters);
      const rawVal = viewValMin + (1 - relY) * Math.max(1e-6, viewValMax - viewValMin);
      const clampedVal = Math.max(targetMeta.min, Math.min(targetMeta.max, rawVal));
      return {
        posMeters,
        val: targetMeta.stepCurve ? Math.round(clampedVal) : clampedVal,
      };
    },
    [clampedPanMeters, viewSpanMeters, quantizeMeters, viewValMin, viewValMax, targetMeta]
  );

  useEffect(() => {
    if (!open) return;
    const onPointerMove = (e: PointerEvent) => {
      if (draggingPointRef.current) {
        const dx = Math.abs(e.clientX - draggingPointRef.current.startClientX);
        const dy = Math.abs(e.clientY - draggingPointRef.current.startClientY);
        if (dx > 2 || dy > 2) {
          draggingPointRef.current.moved = true;
        }
        const coords = clientToCurveCoords(e.clientX, e.clientY);
        if (coords) {
          setDragPreview({
            pointId: draggingPointRef.current.pointId,
            positionMeters: coords.posMeters,
            value: coords.val,
          });
        }
      } else if (regionDragRef.current) {
        const coords = clientToCurveCoords(e.clientX, e.clientY);
        if (coords) {
          const a = regionDragRef.current.anchorMeters;
          const b = coords.posMeters;
          setRegionRange({
            startMeters: Math.min(a, b),
            endMeters: Math.max(a, b),
          });
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (draggingPointRef.current) {
        const drag = draggingPointRef.current;
        draggingPointRef.current = null;
        if (drag.moved) {
          suppressNextSvgClickRef.current = true;
          const coords = clientToCurveCoords(e.clientX, e.clientY);
          if (coords) {
            if (onReplaceAutomationState) {
              applyWithUndo((prev) =>
                moveAutomationPoint(
                  prev,
                  selectedTarget,
                  drag.pointId,
                  coords.posMeters,
                  coords.val
                )
              );
            } else {
              onUpsertAutomationPoint(selectedTarget, coords.posMeters, coords.val);
            }
          }
        }
        setDragPreview(null);
      }
      if (regionDragRef.current) {
        regionDragRef.current = null;
        suppressNextSvgClickRef.current = true;
      }
      dragSvgRectRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [
    open,
    clientToCurveCoords,
    onReplaceAutomationState,
    applyWithUndo,
    selectedTarget,
    onUpsertAutomationPoint,
  ]);

  const displayPoints = useMemo(() => {
    const pts = activeLane?.points ?? [];
    if (!dragPreview) return pts;
    const mapped = pts.map((p) =>
      p.id === dragPreview.pointId
        ? { ...p, positionMeters: dragPreview.positionMeters, value: dragPreview.value }
        : p
    );
    mapped.sort((a, b) => a.positionMeters - b.positionMeters);
    return mapped;
  }, [activeLane?.points, dragPreview]);

  const snapGridMetersLines = useMemo(() => {
    if (snapMetersValue <= 0) return [];
    const maxLines = 48;
    const approxCount = viewSpanMeters / snapMetersValue;
    if (approxCount > maxLines) return [];
    const first = Math.ceil(clampedPanMeters / snapMetersValue) * snapMetersValue;
    const lines: number[] = [];
    for (let m = first; m <= viewEndMeters; m += snapMetersValue) {
      lines.push(m);
    }
    return lines;
  }, [snapMetersValue, viewSpanMeters, clampedPanMeters, viewEndMeters]);

  if (!open) return null;

  const isTouched = Boolean(automation.touchedTargets?.[selectedTarget]);
  const evaluatedAtPlayhead = activeLane
    ? evaluateAutomationLaneAt(
        activeLane,
        livePosMeters,
        automation.touchReleaseGlides?.[selectedTarget]
      )
    : null;

  const svgWidth = 680;
  const svgHeight = 190;
  const padX = 12;
  const padY = 12;

  const valueToYForRange = (val: number, minV: number, maxV: number) => {
    const norm = (val - minV) / Math.max(1e-6, maxV - minV);
    return svgHeight - padY - Math.max(0, Math.min(1, norm)) * (svgHeight - padY * 2);
  };

  const valueToY = (val: number) => valueToYForRange(val, viewValMin, viewValMax);

  const metersToX = (m: number) => {
    const rel = (m - clampedPanMeters) / Math.max(0.01, viewSpanMeters);
    return padX + rel * (svgWidth - padX * 2);
  };

  const buildCurvePathForLane = (
    pts: readonly { positionMeters: number; value: number }[],
    stepCurve: boolean | undefined,
    minV: number,
    maxV: number,
    interpolation?: AutomationLane['interpolation'],
    unit = ''
  ) => {
    if (pts.length === 0) return '';
    const cmds: string[] = [];
    const firstX = metersToX(clampedPanMeters);
    const evalLane: AutomationLane = {
      id: 'preview-curve',
      target: selectedTarget,
      label: '',
      min: minV,
      max: maxV,
      defaultValue: pts[0].value,
      unit,
      stepCurve,
      interpolation,
      points: pts.map((p, idx) => ({
        id: `pv-${idx}`,
        positionMeters: p.positionMeters,
        value: p.value,
      })),
    };
    const startVal = evaluateAutomationLaneAt(evalLane, clampedPanMeters) ?? pts[0].value;
    const firstY = valueToYForRange(startVal, minV, maxV);
    cmds.push(`M ${firstX.toFixed(1)} ${firstY.toFixed(1)}`);
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].positionMeters < clampedPanMeters - 1e-6) continue;
      const px = metersToX(pts[i].positionMeters);
      const py = valueToYForRange(pts[i].value, minV, maxV);
      if (stepCurve) {
        const prevVal = i > 0 ? pts[i - 1].value : startVal;
        const prevY = valueToYForRange(prevVal, minV, maxV);
        cmds.push(`L ${px.toFixed(1)} ${prevY.toFixed(1)}`);
      }
      cmds.push(`L ${px.toFixed(1)} ${py.toFixed(1)}`);
    }
    const lastY = valueToYForRange(pts[pts.length - 1].value, minV, maxV);
    cmds.push(`L ${metersToX(viewEndMeters).toFixed(1)} ${lastY.toFixed(1)}`);
    return cmds.join(' ');
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (toolMode === 'select-region') {
      dragSvgRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
      const coords = clientToCurveCoords(e.clientX, e.clientY);
      if (!coords) {
        dragSvgRectRef.current = null;
        return;
      }
      regionDragRef.current = { anchorMeters: coords.posMeters };
      setRegionRange({ startMeters: coords.posMeters, endMeters: coords.posMeters });
    }
  };

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (suppressNextSvgClickRef.current) {
      suppressNextSvgClickRef.current = false;
      return;
    }
    if (toolMode === 'select-region') return;
    const coords = clientToCurveCoords(e.clientX, e.clientY);
    if (!coords) return;

    if (onReplaceAutomationState) {
      applyWithUndo((prev) =>
        upsertAutomationPoint(
          prev,
          selectedTarget,
          coords.posMeters,
          coords.val,
          0.004,
          targetMeta
        )
      );
    } else {
      onUpsertAutomationPoint(selectedTarget, coords.posMeters, coords.val);
    }
  };

  const formatMetaValue = (
    val: number,
    meta: {
      unit: string;
      stepCurve?: boolean;
      valueLabels?: readonly string[];
    },
    target: AutomationTargetKey
  ) => {
    if (meta.valueLabels && meta.valueLabels.length > 0) {
      const idx = Math.max(0, Math.min(meta.valueLabels.length - 1, Math.round(val)));
      return meta.valueLabels[idx];
    }
    if (meta.stepCurve) return val >= 0.5 ? 'ON' : 'OFF';
    if (meta.unit === 'dB') return `${val >= 0 ? '+' : ''}${val.toFixed(1)} dB`;
    if (meta.unit === 'Hz') return val >= 1000 ? `${(val / 1000).toFixed(2)} kHz` : `${Math.round(val)} Hz`;
    if (meta.unit === 'ms') return `${Math.round(val)} ms`;
    if (meta.unit === '%') return `${Math.round(val)}%`;
    if (target.endsWith(':pan') || target.endsWith(':auxPan') || target.endsWith(':aux2Pan') || target.endsWith(':tapeCuePan')) {
      return Math.abs(val) < 0.03
        ? 'C'
        : val < 0
        ? `L${Math.round(Math.abs(val) * 100)}`
        : `R${Math.round(val * 100)}`;
    }
    return `${Math.round(val * 100)}%`;
  };

  const formatTargetValue = (val: number) => formatMetaValue(val, targetMeta, selectedTarget);

  const handleCapturePoint = () => {
    if (onReplaceAutomationState) {
      applyWithUndo(
        (prev) =>
          upsertAutomationPoint(
            prev,
            selectedTarget,
            livePosMeters,
            currentLiveValue,
            0.004,
            targetMeta
          ),
        `Punto capturado en ${targetMeta.label}.`
      );
    } else {
      onUpsertAutomationPoint(selectedTarget, livePosMeters, currentLiveValue);
    }
  };

  const handleRemovePoint = (pointId: string) => {
    if (selectedPointId === pointId) setSelectedPointId(null);
    if (onReplaceAutomationState) {
      applyWithUndo((prev) => ({
        ...prev,
        lanes: prev.lanes.map((l) =>
          l.target === selectedTarget
            ? { ...l, points: l.points.filter((p) => p.id !== pointId) }
            : l
        ),
      }));
    } else {
      onRemoveAutomationPoint(selectedTarget, pointId);
    }
  };

  const handleClearLane = () => {
    setSelectedPointId(null);
    if (onReplaceAutomationState) {
      applyWithUndo((prev) => {
        const nextGlides = { ...(prev.touchReleaseGlides ?? {}) };
        delete nextGlides[selectedTarget];
        return {
          ...prev,
          touchReleaseGlides: nextGlides,
          lanes: prev.lanes.filter((l) => l.target !== selectedTarget),
        };
      }, `Pista ${targetMeta.label} limpiada.`);
    } else {
      onClearAutomationLane(selectedTarget);
    }
  };

  const handleCopyRegion = () => {
    if (!activeLane || !regionRange || regionRange.endMeters - regionRange.startMeters < 0.005) {
      setEditorNotice('Seleccioná una región temporal primero (modo Sel. Región).');
      return;
    }
    const seg = copyAutomationSegment(activeLane, regionRange.startMeters, regionRange.endMeters);
    if (!seg) {
      setEditorNotice('No hay puntos en la región seleccionada.');
      return;
    }
    setClipboard(seg);
    setEditorNotice(
      `Segmento copiado (${seg.durationMeters.toFixed(2)} m · ${seg.points.length} pts).`
    );
  };

  const commitSelectedPointEdit = (nextPosMeters: number, nextValue: number) => {
    if (!selectedPoint) return;
    const clampedPos = Math.max(0, Math.min(cassette.totalLengthMeters, nextPosMeters));
    const clampedVal = Math.max(targetMeta.min, Math.min(targetMeta.max, nextValue));
    const finalVal = targetMeta.stepCurve ? Math.round(clampedVal) : clampedVal;
    if (onReplaceAutomationState) {
      applyWithUndo(
        (prev) => moveAutomationPoint(prev, selectedTarget, selectedPoint.id, clampedPos, finalVal),
        `Punto actualizado (${clampedPos.toFixed(2)} m · ${formatTargetValue(finalVal)}).`
      );
    } else {
      onRemoveAutomationPoint(selectedTarget, selectedPoint.id);
      onUpsertAutomationPoint(selectedTarget, clampedPos, finalVal);
    }
  };

  const handlePasteRegion = () => {
    if (!clipboard) {
      setEditorNotice('El portapapeles de automatización está vacío.');
      return;
    }
    if (!pasteCompatibility.compatible) {
      setEditorNotice(
        pasteCompatibility.reason ??
          'El segmento copiado no es compatible con el parámetro de destino.'
      );
      return;
    }
    if (onReplaceAutomationState) {
      applyWithUndo(
        (prev) =>
          pasteAutomationSegment(prev, selectedTarget, clipboard, livePosMeters, true, autoHardwareCtx),
        `Segmento pegado en ${targetMeta.label} @ ${livePosMeters.toFixed(2)} m.`
      );
    } else {
      for (const pt of clipboard.points) {
        onUpsertAutomationPoint(selectedTarget, livePosMeters + pt.offsetMeters, pt.value);
      }
    }
  };

  const handleDeleteRegion = () => {
    if (!activeLane || !regionRange || regionRange.endMeters - regionRange.startMeters < 0.005) {
      setEditorNotice('Seleccioná una región temporal para borrar.');
      return;
    }
    if (onReplaceAutomationState) {
      applyWithUndo(
        (prev) =>
          deleteAutomationSegment(
            prev,
            selectedTarget,
            regionRange.startMeters,
            regionRange.endMeters
          ),
        'Región eliminada de la curva.'
      );
    }
  };

  const handleDuplicateLane = () => {
    if (!activeLane || activeLane.points.length === 0 || dupDestTarget === selectedTarget) {
      return;
    }
    if (!dupCompatibility.compatible) {
      setEditorNotice(
        dupCompatibility.reason ??
          'La pista de destino no es compatible para duplicar esta curva.'
      );
      return;
    }
    const dupChNum = parseChannelNumberFromTarget(dupDestTarget);
    const dupCh = dupChNum !== null ? session.mixer.channels[dupChNum - 1] : undefined;
    const destDesc = describeAutomationTarget(
      dupDestTarget,
      session.universalRouting,
      hardwareConfig,
      dupCh?.eqModelId ?? hardwareConfig.identity.machineId,
      dupCh?.preampModelId ?? hardwareConfig.identity.machineId
    );
    if (onReplaceAutomationState) {
      applyWithUndo(
        (prev) => duplicateAutomationLane(prev, selectedTarget, dupDestTarget, autoHardwareCtx),
        `Automatización duplicada hacia "${destDesc.label}".`
      );
    }
  };

  const toggleOverlayTarget = (t: AutomationTargetKey) => {
    if (t === selectedTarget) return;
    setOverlayTargets((prev) =>
      prev.includes(t) ? prev.filter((x) => x !== t) : [...prev.slice(-3), t]
    );
  };

  const touchReturnSec = automation.touchReturnSeconds ?? DEFAULT_TOUCH_RETURN_SECONDS;
  const channelCount = session.mixer.channels.length;
  const isAutomatedLane = Boolean(activeLane && activeLane.points.length > 0);
  const isManuallyControlled = !isAutomatedLane || !effectiveModeInfo.enabled;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="case-auto-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-5xl p-4 max-h-[94vh] overflow-y-auto flex flex-col gap-2.5"
        data-testid="case-automation-dialog"
      >
        {/* Header */}
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b"
        >
          <div>
            <h2 id="case-auto-title" className="text-base font-display font-bold">
              C.A.S.E. Automation System · {hardwareConfig.identity.shortName}
            </h2>
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
              Sincronizada al reloj de audio y posición física de cinta (m) · Paridad exacta en vivo y mixdown offline
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {onReplaceAutomationState && (
              <>
                <button
                  type="button"
                  data-testid="auto-undo-btn"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  title="Deshacer último cambio de automatización"
                  className="case-drawn-btn px-2 py-1 text-[11px] font-mono cursor-pointer disabled:opacity-40"
                >
                  ↶ Deshacer
                </button>
                <button
                  type="button"
                  data-testid="auto-redo-btn"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  title="Rehacer cambio de automatización"
                  className="case-drawn-btn px-2 py-1 text-[11px] font-mono cursor-pointer disabled:opacity-40"
                >
                  ↷ Rehacer
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>

        {/* Global Controls & Touch Return */}
        <div className="case-panel p-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="auto-global-enable-btn"
              aria-pressed={automation.enabled}
              onClick={() => onSetAutomationEnabled(!automation.enabled)}
              style={
                automation.enabled
                  ? {
                      backgroundColor: 'var(--case-ok)',
                      color: 'var(--case-ok-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : undefined
              }
              className="case-drawn-btn px-3 py-1 text-xs font-mono font-bold cursor-pointer whitespace-nowrap"
            >
              {automation.enabled ? 'AUTOMATIZACIÓN: ON' : 'AUTOMATIZACIÓN: OFF'}
            </button>

            <div
              className="case-well flex items-center gap-1 p-1"
              role="group"
              aria-label="Modo global de automatización"
            >
              {MODES.map((m) => {
                const active = automation.globalMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-testid={`auto-mode-${m.id}-btn`}
                    aria-pressed={active}
                    onClick={() => onSetAutomationMode(m.id)}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--case-accent)',
                            color: 'var(--case-accent-ink)',
                          }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="px-2 py-1 text-[11px] font-mono font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {onSetTouchReturnSeconds && (
              <label
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex items-center gap-1.5 text-[11px] font-mono"
                title="Tiempo de retorno progresivo hacia la curva grabada al soltar un control en modo TOUCH"
              >
                <span>Retorno TOUCH:</span>
                <input
                  type="range"
                  data-testid="auto-touch-return-input"
                  aria-label="Tiempo de retorno TOUCH en segundos"
                  min={0.05}
                  max={3.0}
                  step={0.05}
                  value={touchReturnSec}
                  onChange={(e) => onSetTouchReturnSeconds(Number(e.target.value))}
                  className="case-range w-20 cursor-pointer"
                />
                <span style={{ color: 'var(--case-accent)' }} className="font-bold tabular-nums w-10">
                  {touchReturnSec.toFixed(2)}s
                </span>
              </label>
            )}
          </div>

          <div
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[11px] font-mono tabular-nums"
          >
            {automatedLanes.length} pistas grabadas · Posición {livePosMeters.toFixed(2)} m (
            {(livePosMeters / nominalSpeedMps).toFixed(2)} s)
          </div>
        </div>

        {/* Per-Channel Automation Strips (Req 10) */}
        {onSetChannelConfig && (
          <div className="case-panel p-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span style={{ color: 'var(--case-ink-muted)' }} className="font-bold uppercase tracking-wider">
                Control de Automatización por Canal (Precedencia: Pista &gt; Canal &gt; Global)
              </span>
              <span style={{ color: 'var(--case-ink-muted)' }}>
                {hardwareConfig.identity.shortName} · {channelCount} canales
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-1.5">
              {Array.from({ length: channelCount }, (_, idx) => {
                const chNum = idx + 1;
                const cfg: AutomationChannelConfig = automation.channelConfigs?.[String(chNum)] ?? {
                  enabled: true,
                  mode: 'inherit',
                };
                const chLaneCount = automatedLanes.filter(
                  (l) => parseChannelNumberFromTarget(l.target) === chNum
                ).length;
                return (
                  <div
                    key={chNum}
                    className="case-panel-soft p-1.5 flex flex-col gap-1 text-[10px] font-mono"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        data-testid={`auto-channel-${chNum}-enable-btn`}
                        aria-pressed={cfg.enabled}
                        onClick={() => onSetChannelConfig(chNum, { enabled: !cfg.enabled })}
                        style={
                          cfg.enabled
                            ? {
                                backgroundColor: 'var(--case-ok)',
                                color: 'var(--case-ok-ink)',
                                borderColor: 'var(--case-border)',
                              }
                            : undefined
                        }
                        className="case-drawn-btn px-1.5 py-0.5 text-[9.5px] font-bold cursor-pointer"
                      >
                        CH {chNum}: {cfg.enabled ? 'ON' : 'OFF'}
                      </button>
                      <span
                        style={{
                          color: chLaneCount > 0 ? 'var(--case-accent)' : 'var(--case-ink-muted)',
                        }}
                        className="text-[9px] font-bold tabular-nums"
                      >
                        {chLaneCount > 0 ? `${chLaneCount} AUTO` : 'MANUAL'}
                      </span>
                    </div>
                    <select
                      aria-label={`Modo automatización Canal ${chNum}`}
                      data-testid={`auto-channel-${chNum}-mode-select`}
                      value={cfg.mode}
                      disabled={!cfg.enabled}
                      onChange={(e) =>
                        onSetChannelConfig(chNum, {
                          mode: e.target.value as 'inherit' | AutomationMode,
                        })
                      }
                      className="case-select w-full px-1 py-0.5 text-[9.5px]"
                    >
                      <option value="inherit">Global ({automation.globalMode.toUpperCase()})</option>
                      {MODES.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Automated vs Manual Overview Chips */}
        {automatedLanes.length > 0 && (
          <div className="case-panel-soft p-2 flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
            <span style={{ color: 'var(--case-ink-muted)' }} className="font-bold mr-1">
              Parámetros automatizados:
            </span>
            {automatedLanes.map((lane) => {
              const isSelected = lane.target === selectedTarget;
              const overlayIdx = overlayTargets.indexOf(lane.target);
              const eff = getEffectiveAutomationMode(automation, lane.target, lane);
              return (
                <div key={lane.target} className="inline-flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryFilter('all');
                      setSelectedTarget(lane.target);
                      setSelectedPointId(null);
                    }}
                    style={
                      isSelected
                        ? {
                            backgroundColor: 'var(--case-accent)',
                            color: 'var(--case-accent-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`case-drawn-btn px-1.5 py-0.5 text-[9.5px] cursor-pointer ${
                      !eff.enabled || lane.bypassed ? 'opacity-60 line-through' : ''
                    }`}
                    title={`${lane.label} (${lane.points.length} pts · Modo ${eff.mode.toUpperCase()})`}
                  >
                    {lane.label} ({lane.points.length})
                  </button>
                  {!isSelected && (
                    <button
                      type="button"
                      onClick={() => toggleOverlayTarget(lane.target)}
                      title="Superponer esta curva en el gráfico para comparar"
                      style={
                        overlayIdx >= 0
                          ? {
                              backgroundColor: OVERLAY_COLORS[overlayIdx % OVERLAY_COLORS.length],
                              color: '#0b0e14',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className="case-drawn-btn px-1 py-0.5 text-[9px] font-bold cursor-pointer"
                    >
                      {overlayIdx >= 0 ? '★' : '+'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Lane Selector, Filter & Actions */}
        <div className="case-panel p-2.5 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono">
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'channel', label: 'Canal' },
                  ...(hasMonmixCategory ? [{ id: 'monmix' as const, label: 'MONMIX' }] : []),
                  { id: 'return', label: 'Retornos' },
                  { id: 'master', label: 'Master' },
                  { id: 'fx', label: 'FX / Insertos' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className={`px-2 py-0.5 rounded-[2px] cursor-pointer font-bold ${
                    categoryFilter === cat.id ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={onlyAutomated}
                onClick={() => setOnlyAutomated((v) => !v)}
                className={`ml-1 px-2 py-0.5 rounded-[2px] cursor-pointer font-bold ${
                  onlyAutomated ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                }`}
              >
                Solo automatizados ({automatedLanes.length})
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-[10px] font-mono">
              <span
                style={{
                  backgroundColor: isManuallyControlled
                    ? 'rgba(148,163,184,0.18)'
                    : 'rgba(245,158,11,0.2)',
                  color: isManuallyControlled ? 'var(--case-ink-muted)' : 'var(--case-accent)',
                  borderColor: 'var(--case-border)',
                }}
                className="px-2 py-0.5 rounded-[2px] border font-bold"
              >
                {isAutomatedLane
                  ? effectiveModeInfo.enabled
                    ? `AUTOMATIZADO · ${effectiveModeInfo.mode.toUpperCase()}`
                    : 'MANUAL (BYPASS / OFF)'
                  : 'CONTROL MANUAL'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-2 items-end">
            <label style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
              Parámetro / Pista de automatización ({filteredTargets.length} disponibles en {hardwareConfig.identity.shortName})
              <select
                data-testid="auto-lane-select"
                value={selectedTarget}
                onChange={(e) => {
                  setSelectedTarget(e.target.value as AutomationTargetKey);
                  setSelectedPointId(null);
                }}
                className="case-select mt-1 w-full px-2 py-1.5 text-xs"
              >
                {filteredTargets.map(({ target: t, meta }) => {
                  const lane = laneByTarget.get(t);
                  const count = lane?.points.length ?? 0;
                  return (
                    <option key={t} value={t}>
                      {meta.label}
                      {count > 0
                        ? ` [AUTO · ${count} pts${lane?.bypassed ? ' · BYPASS' : ''}]`
                        : ' [Manual]'}
                    </option>
                  );
                })}
              </select>
            </label>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="auto-touch-hold-btn"
                onPointerDown={() => onSetAutomationTouch(selectedTarget, true)}
                onPointerUp={() => onSetAutomationTouch(selectedTarget, false)}
                onPointerLeave={() => {
                  if (isTouched) onSetAutomationTouch(selectedTarget, false);
                }}
                onClick={() => onSetAutomationTouch(selectedTarget, !isTouched)}
                style={
                  isTouched
                    ? {
                        backgroundColor: 'var(--case-danger)',
                        color: 'var(--case-danger-ink)',
                      }
                    : undefined
                }
                className="case-drawn-btn px-2.5 py-1.5 text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap"
              >
                {isTouched ? 'TOUCH ACTIVO' : 'Touch Control'}
              </button>
              <button
                type="button"
                data-testid="auto-capture-point-btn"
                onClick={handleCapturePoint}
                className="case-drawn-btn-accent px-2.5 py-1.5 text-[11px] font-mono font-bold cursor-pointer whitespace-nowrap"
              >
                Capturar punto ({formatTargetValue(currentLiveValue)})
              </button>
              <button
                type="button"
                data-testid="auto-clear-lane-btn"
                disabled={!activeLane || activeLane.points.length === 0}
                onClick={handleClearLane}
                style={{ color: 'var(--case-danger)' }}
                className="case-drawn-btn px-2.5 py-1.5 text-[11px] font-mono cursor-pointer disabled:opacity-45 whitespace-nowrap"
              >
                Limpiar pista
              </button>
            </div>
          </div>

          {/* Per-lane Mode & Bypass */}
          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="pt-2 border-t flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
          >
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--case-ink-muted)' }}>Modo pista:</span>
                <select
                  data-testid="auto-lane-mode-select"
                  value={activeLane?.mode ?? 'inherit'}
                  disabled={!activeLane}
                  onChange={(e) =>
                    onSetAutomationLaneConfig(selectedTarget, {
                      mode: e.target.value as 'inherit' | AutomationMode,
                    })
                  }
                  className="case-select px-1.5 py-0.5 text-[11px]"
                >
                  <option value="inherit">Heredar ({effectiveModeInfo.mode.toUpperCase()})</option>
                  {MODES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                disabled={!activeLane}
                aria-pressed={Boolean(activeLane?.bypassed)}
                onClick={() =>
                  onSetAutomationLaneConfig(selectedTarget, {
                    bypassed: !activeLane?.bypassed,
                  })
                }
                className="case-drawn-btn px-2 py-0.5 text-[11px] font-mono cursor-pointer disabled:opacity-45"
              >
                {activeLane?.bypassed ? 'Bypass: SÍ' : 'Bypass: NO'}
              </button>
            </div>

            <div className="tabular-nums">
              Valor actual consola: <strong>{formatTargetValue(currentLiveValue)}</strong>
              {evaluatedAtPlayhead !== null && (
                <>
                  {' '}
                  · Curva en playhead: <strong>{formatTargetValue(evaluatedAtPlayhead)}</strong>
                </>
              )}
            </div>
          </div>

          {/* Editing Toolbar: Tools, Snap, Zoom H/V, Segment Copy/Paste/Delete, Duplicate Lane */}
          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="pt-2 border-t flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="case-well flex items-center gap-0.5 p-0.5">
                <button
                  type="button"
                  data-testid="auto-tool-edit-btn"
                  onClick={() => setToolMode('edit')}
                  className={`px-2 py-0.5 rounded-[2px] cursor-pointer font-bold ${
                    toolMode === 'edit' ? 'case-drawn-btn-accent' : ''
                  }`}
                >
                  Editar puntos
                </button>
                <button
                  type="button"
                  data-testid="auto-tool-region-btn"
                  onClick={() => setToolMode('select-region')}
                  className={`px-2 py-0.5 rounded-[2px] cursor-pointer font-bold ${
                    toolMode === 'select-region' ? 'case-drawn-btn-accent' : ''
                  }`}
                >
                  Sel. Región
                </button>
              </div>

              <label className="flex items-center gap-1">
                <span style={{ color: 'var(--case-ink-muted)' }}>Snap:</span>
                <select
                  data-testid="auto-snap-select"
                  value={snapSeconds}
                  onChange={(e) => setSnapSeconds(Number(e.target.value))}
                  className="case-select px-1 py-0.5 text-[10px]"
                >
                  {SNAP_OPTIONS_SEC.map((opt) => (
                    <option key={opt.seconds} value={opt.seconds}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1">
                <span style={{ color: 'var(--case-ink-muted)' }}>Zoom H:</span>
                <select
                  data-testid="auto-zoom-h-select"
                  value={zoomH}
                  onChange={(e) => setZoomH(Number(e.target.value))}
                  className="case-select px-1 py-0.5 text-[10px]"
                >
                  <option value={1}>1× ({totalSpanMeters.toFixed(1)}m)</option>
                  <option value={2}>2×</option>
                  <option value={4}>4×</option>
                  <option value={8}>8×</option>
                </select>
              </label>

              <label className="flex items-center gap-1">
                <span style={{ color: 'var(--case-ink-muted)' }}>Zoom V:</span>
                <select
                  data-testid="auto-zoom-v-select"
                  value={zoomV}
                  onChange={(e) => setZoomV(Number(e.target.value))}
                  className="case-select px-1 py-0.5 text-[10px]"
                >
                  <option value={1}>1×</option>
                  <option value={1.5}>1.5×</option>
                  <option value={2}>2×</option>
                  <option value={4}>4×</option>
                </select>
              </label>

              {zoomH > 1 && (
                <input
                  type="range"
                  aria-label="Desplazamiento horizontal de curva"
                  min={0}
                  max={Math.max(0.01, maxPanMeters)}
                  step={0.01}
                  value={clampedPanMeters}
                  onChange={(e) => setPanMeters(Number(e.target.value))}
                  className="case-range w-20 cursor-pointer"
                />
              )}

              <button
                type="button"
                aria-pressed={followPlayhead}
                onClick={() => setFollowPlayhead((f) => !f)}
                className={`px-1.5 py-0.5 rounded-[2px] cursor-pointer ${
                  followPlayhead ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                }`}
              >
                Seguir
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="auto-copy-region-btn"
                disabled={!activeLane || !regionRange || regionRange.endMeters - regionRange.startMeters < 0.005}
                onClick={handleCopyRegion}
                className="case-drawn-btn px-2 py-0.5 cursor-pointer disabled:opacity-40"
              >
                Copiar región
              </button>
              <button
                type="button"
                data-testid="auto-paste-region-btn"
                disabled={!clipboard}
                onClick={handlePasteRegion}
                className="case-drawn-btn px-2 py-0.5 cursor-pointer disabled:opacity-40"
              >
                Pegar @ Playhead
              </button>
              <button
                type="button"
                data-testid="auto-delete-region-btn"
                disabled={!activeLane || !regionRange || regionRange.endMeters - regionRange.startMeters < 0.005}
                onClick={handleDeleteRegion}
                style={{ color: 'var(--case-danger)' }}
                className="case-drawn-btn px-2 py-0.5 cursor-pointer disabled:opacity-40"
              >
                Borrar región
              </button>
            </div>
          </div>

          {/* Duplicate Lane + Point Actions + Comparison Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
            <div className="flex flex-wrap items-center gap-1.5">
              <span style={{ color: 'var(--case-ink-muted)' }}>Duplicar pista →</span>
              <select
                aria-label="Destino duplicación de automatización"
                data-testid="auto-duplicate-dest-select"
                value={dupDestTarget}
                onChange={(e) => setDupDestTarget(e.target.value as AutomationTargetKey)}
                className="case-select px-1.5 py-0.5 text-[10px] max-w-[200px]"
              >
                {catalogTargets
                  .filter((c) => c.target !== selectedTarget)
                  .map((c) => (
                    <option key={c.target} value={c.target}>
                      {c.meta.label}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                data-testid="auto-duplicate-lane-btn"
                disabled={!activeLane || activeLane.points.length === 0}
                onClick={handleDuplicateLane}
                className="case-drawn-btn px-2 py-0.5 cursor-pointer disabled:opacity-40"
              >
                Duplicar
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedPointId && activeLane?.points.some((p) => p.id === selectedPointId) && (
                <button
                  type="button"
                  onClick={() => handleRemovePoint(selectedPointId)}
                  style={{ color: 'var(--case-danger)' }}
                  className="case-drawn-btn px-2 py-0.5 cursor-pointer font-bold"
                >
                  Eliminar punto sel.
                </button>
              )}
              {regionRange && regionRange.endMeters - regionRange.startMeters >= 0.005 && (
                <span style={{ color: 'var(--case-accent)' }}>
                  Región: {regionRange.startMeters.toFixed(2)}–{regionRange.endMeters.toFixed(2)} m
                </span>
              )}
            </div>
          </div>

          {(!pasteCompatibility.compatible || !dupCompatibility.compatible) && (
            <div
              data-testid="auto-compat-warning"
              style={{ color: 'var(--case-danger)' }}
              className="text-[10px] font-mono"
            >
              {!pasteCompatibility.compatible ? pasteCompatibility.reason : dupCompatibility.reason}
            </div>
          )}
          {editorNotice && (
            <div
              data-testid="auto-editor-notice"
              style={{ color: 'var(--case-accent)' }}
              className="text-[10px] font-mono"
            >
              {editorNotice}
            </div>
          )}

          {/* Interactive SVG Envelope Canvas */}
          <div className="case-well p-2">
            <div
              style={{ color: 'var(--case-well-muted)' }}
              className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono mb-1"
            >
              <span>
                {toolMode === 'edit'
                  ? 'Clic para crear punto · Arrastrá nodos para mover · Clic derecho para eliminar'
                  : 'Arrastrá horizontalmente para seleccionar una región temporal'}
              </span>
              <span>
                Vista H: {clampedPanMeters.toFixed(2)}–{viewEndMeters.toFixed(2)} m · Rango V:{' '}
                {formatTargetValue(viewValMin)} .. {formatTargetValue(viewValMax)}
              </span>
            </div>

            {overlayTargets.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-[9.5px] font-mono mb-1">
                <span className="text-[#f59e0b] font-bold">● {targetMeta.label}</span>
                {overlayTargets.map((ot, i) => {
                  const ol = laneByTarget.get(ot);
                  if (!ol) return null;
                  return (
                    <span
                      key={ot}
                      style={{ color: OVERLAY_COLORS[i % OVERLAY_COLORS.length] }}
                      className="font-semibold"
                    >
                      ◌ {ol.label}
                    </span>
                  );
                })}
              </div>
            )}

            <svg
              ref={svgRef}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              onPointerDown={handleSvgPointerDown}
              onClick={handleSvgClick}
              data-testid="auto-curve-svg"
              className={`w-full h-44 ${
                toolMode === 'select-region' ? 'cursor-ew-resize' : 'cursor-crosshair'
              } select-none rounded-[2px] bg-[#14171c]`}
            >
              {/* Snap vertical grid */}
              {snapGridMetersLines.map((m) => (
                <line
                  key={`grid-${m.toFixed(4)}`}
                  x1={metersToX(m)}
                  y1={padY}
                  x2={metersToX(m)}
                  y2={svgHeight - padY}
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth="1"
                />
              ))}

              {/* Horizontal reference lines */}
              <line
                x1={padX}
                y1={padY}
                x2={svgWidth - padX}
                y2={padY}
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1"
              />
              <line
                x1={padX}
                y1={svgHeight / 2}
                x2={svgWidth - padX}
                y2={svgHeight / 2}
                stroke="rgba(255,255,255,0.16)"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <line
                x1={padX}
                y1={svgHeight - padY}
                x2={svgWidth - padX}
                y2={svgHeight - padY}
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1"
              />

              {/* Selected time region highlight */}
              {regionRange && regionRange.endMeters > regionRange.startMeters && (
                <rect
                  x={Math.max(padX, metersToX(regionRange.startMeters))}
                  y={padY}
                  width={Math.max(
                    2,
                    Math.min(svgWidth - padX, metersToX(regionRange.endMeters)) -
                      Math.max(padX, metersToX(regionRange.startMeters))
                  )}
                  height={svgHeight - padY * 2}
                  fill="rgba(56, 189, 248, 0.16)"
                  stroke="#38bdf8"
                  strokeDasharray="3 2"
                  strokeWidth="1"
                />
              )}

              {/* Comparison overlay curves */}
              {overlayTargets.map((ot, i) => {
                const ol = laneByTarget.get(ot);
                if (!ol || ol.points.length === 0) return null;
                const pathD = buildCurvePathForLane(
                  ol.points,
                  ol.stepCurve,
                  ol.min,
                  ol.max,
                  ol.interpolation,
                  ol.unit
                );
                return (
                  <path
                    key={`overlay-${ot}`}
                    d={pathD}
                    fill="none"
                    stroke={OVERLAY_COLORS[i % OVERLAY_COLORS.length]}
                    strokeOpacity="0.65"
                    strokeDasharray="5 3"
                    strokeWidth="1.6"
                  />
                );
              })}

              {/* Primary active curve */}
              {activeLane && displayPoints.length > 0 && (
                <path
                  d={buildCurvePathForLane(
                    displayPoints,
                    targetMeta.stepCurve,
                    viewValMin,
                    viewValMax,
                    targetMeta.interpolation,
                    targetMeta.unit
                  )}
                  fill="none"
                  stroke={activeLane.bypassed ? '#6b7280' : '#f59e0b'}
                  strokeWidth="2.3"
                />
              )}

              {/* Breakpoint nodes */}
              {displayPoints.map((pt) => {
                const isSelectedPt = pt.id === selectedPointId || dragPreview?.pointId === pt.id;
                const cx = metersToX(pt.positionMeters);
                const cy = valueToY(pt.value);
                return (
                  <circle
                    key={pt.id}
                    cx={cx}
                    cy={cy}
                    r={isSelectedPt ? 5.6 : 4.4}
                    fill={isSelectedPt ? '#fef08a' : '#fbbf24'}
                    stroke={isSelectedPt ? '#ef4444' : '#111318'}
                    strokeWidth={isSelectedPt ? 2 : 1.4}
                    className="cursor-grab active:cursor-grabbing"
                    onPointerDown={(e) => {
                      if (toolMode !== 'edit' || e.button !== 0) return;
                      e.stopPropagation();
                      dragSvgRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
                      setSelectedPointId(pt.id);
                      draggingPointRef.current = {
                        pointId: pt.id,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        moved: false,
                      };
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedPointId(pt.id);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleRemovePoint(pt.id);
                    }}
                  />
                );
              })}

              {/* Playhead indicator */}
              {livePosMeters >= clampedPanMeters && livePosMeters <= viewEndMeters && (
                <line
                  x1={metersToX(livePosMeters)}
                  y1={4}
                  x2={metersToX(livePosMeters)}
                  y2={svgHeight - 4}
                  stroke="#ef4444"
                  strokeWidth="1.8"
                />
              )}
            </svg>
          </div>

          {/* Selected Breakpoint Exact Numeric/Step Editor */}
          {selectedPoint && (
            <div
              data-testid="auto-point-inspector"
              className="case-panel-soft p-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums"
            >
              <span style={{ color: 'var(--case-accent)' }} className="font-bold">
                Punto seleccionado:
              </span>
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="flex items-center gap-1">
                  <span style={{ color: 'var(--case-ink-muted)' }}>Pos (m):</span>
                  <input
                    type="number"
                    data-testid="auto-point-pos-input"
                    aria-label="Posición exacta en metros"
                    min={0}
                    max={cassette.totalLengthMeters}
                    step={0.01}
                    value={pointPosDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setPointPosDraft(raw);
                      const parsed = Number(raw);
                      if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 0) {
                        commitSelectedPointEdit(parsed, selectedPoint.value);
                      }
                    }}
                    className="case-select w-20 px-1.5 py-0.5 text-[10.5px]"
                  />
                </label>

                <label className="flex items-center gap-1">
                  <span style={{ color: 'var(--case-ink-muted)' }}>Tiempo (s):</span>
                  <input
                    type="number"
                    data-testid="auto-point-time-input"
                    aria-label="Tiempo exacto en segundos"
                    min={0}
                    max={cassette.totalLengthMeters / nominalSpeedMps}
                    step={0.05}
                    value={pointTimeDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setPointTimeDraft(raw);
                      const sec = Number(raw);
                      if (raw.trim() !== '' && Number.isFinite(sec) && sec >= 0) {
                        commitSelectedPointEdit(sec * nominalSpeedMps, selectedPoint.value);
                      }
                    }}
                    className="case-select w-20 px-1.5 py-0.5 text-[10.5px]"
                  />
                </label>

                <label className="flex items-center gap-1">
                  <span style={{ color: 'var(--case-ink-muted)' }}>
                    Valor{targetMeta.unit ? ` (${targetMeta.unit})` : ''}:
                  </span>
                  {targetMeta.stepCurve ? (
                    <select
                      data-testid="auto-point-value-select"
                      aria-label="Valor discreto exacto"
                      value={String(Math.round(selectedPoint.value))}
                      onChange={(e) => {
                        const parsed = Number(e.target.value);
                        if (Number.isFinite(parsed)) {
                          commitSelectedPointEdit(selectedPoint.positionMeters, parsed);
                        }
                      }}
                      className="case-select px-1.5 py-0.5 text-[10.5px]"
                    >
                      {(targetMeta.valueLabels && targetMeta.valueLabels.length > 0
                        ? targetMeta.valueLabels
                        : ['OFF', 'ON']
                      ).map((lbl, idx) => (
                        <option key={`${lbl}-${idx}`} value={String(idx)}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="number"
                      data-testid="auto-point-value-input"
                      aria-label="Valor numérico exacto"
                      min={targetMeta.min}
                      max={targetMeta.max}
                      step={
                        targetMeta.unit === 'Hz' || targetMeta.unit === 'ms'
                          ? 1
                          : targetMeta.unit === 'dB' || targetMeta.unit === '%'
                          ? 0.5
                          : 0.01
                      }
                      value={pointValDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setPointValDraft(raw);
                        const parsed = Number(raw);
                        if (raw.trim() !== '' && Number.isFinite(parsed)) {
                          commitSelectedPointEdit(selectedPoint.positionMeters, parsed);
                        }
                      }}
                      className="case-select w-24 px-1.5 py-0.5 text-[10.5px]"
                    />
                  )}
                </label>
              </div>
            </div>
          )}

          {/* Breakpoints Table */}
          {activeLane && activeLane.points.length > 0 ? (
            <div className="max-h-36 overflow-y-auto">
              <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                <thead>
                  <tr
                    style={{ borderColor: 'var(--case-border)', color: 'var(--case-ink-muted)' }}
                    className="border-b"
                  >
                    <th className="py-1 pr-2">Posición</th>
                    <th className="py-1 pr-2">Tiempo</th>
                    <th className="py-1 pr-2">Valor</th>
                    <th className="py-1 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--case-border-muted)]">
                  {activeLane.points.map((pt) => (
                    <tr
                      key={pt.id}
                      onClick={() => setSelectedPointId(pt.id)}
                      className={
                        selectedPointId === pt.id ? 'bg-[rgba(245,158,11,0.12)]' : undefined
                      }
                    >
                      <td className="py-1 pr-2">{pt.positionMeters.toFixed(3)} m</td>
                      <td className="py-1 pr-2">
                        {(pt.positionMeters / nominalSpeedMps).toFixed(2)} s
                      </td>
                      <td className="py-1 pr-2 font-bold">{formatTargetValue(pt.value)}</td>
                      <td className="py-1 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemovePoint(pt.id);
                          }}
                          style={{ color: 'var(--case-danger)' }}
                          className="case-drawn-btn px-1.5 py-0.5 text-[10px] cursor-pointer"
                        >
                          Eliminar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs font-mono">
              Sin puntos grabados en {targetMeta.label} (permanece bajo control manual). Activá modo WRITE / TOUCH / LATCH durante la reproducción o hacé clic sobre el gráfico para crear puntos.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
