import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { AudioEngine } from '../../engine/AudioEngine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createInitialSessionForMachine } from '../../session/Session';
import { SELECTABLE_TAPE_FORMULATIONS, TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import { EMPTY_TRACK_SIGNAL_ACTIVITY } from '../../cassette/TapeActivity';
import { CassetteBay244 } from '../../ui/cassette/CassetteBay244';
import { CassetteSessionDialog } from '../../ui/dialogs/CassetteSessionDialog';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { TransportPanel244 } from '../../ui/transport/TransportPanel244';

describe('Mejoras visuales, nombres simplificados, timeline de señal y layout 1280x720', () => {
  it('renderiza nombres exclusivos CATE 144 (1979) y CATSAM 244 (1982) y estructura compacta para 1280x720', () => {
    const html = renderToStaticMarkup(React.createElement(App));

    expect(html).toContain('CATE 144 (1979)');
    expect(html).toContain('CATSAM 244 (1982)');
    expect(html).not.toContain('TEAC 144');
    expect(html).not.toContain('TASCAM 244');

    // Identidad visual de inicio (CATE 144) y clases estructurales de layout compacto
    expect(html).toContain('chassis-teac-144');
    expect(html).toContain('lg:grid-cols-[588px_1fr]');
    expect(html).toContain('xl:grid-cols-[596px_1fr]');
    expect(html).toContain('sm:grid-cols-[225px_1fr]');
    expect(html).toContain('max-w-[196px]');
    expect(html).toContain('grid-cols-6');
    expect(html).toContain('piano-key');
    expect(html).toContain('data-testid="channel-1-mute-btn"');
    expect(html).toContain('data-testid="channel-1-solo-btn"');
    expect(html).toContain('data-testid="channel-4-mute-btn"');
    expect(html).toContain('data-testid="channel-4-solo-btn"');
  });

  it('diferencia visualmente ChannelStrip244 entre CATE 144 y CATSAM 244', () => {
    const sess144 = createInitialSessionForMachine({
      id: 'vis-144',
      cassetteId: 'cas-144',
      machineId: 'teac-144',
    });
    const html144 = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess144.mixer.channels[0],
        allChannels: sess144.mixer.channels,
        recordingMode: sess144.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TEAC_144_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    const sess244 = createInitialSessionForMachine({
      id: 'vis-244',
      cassetteId: 'cas-244',
      machineId: 'tascam-244',
    });
    const html244 = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess244.mixer.channels[0],
        allChannels: sess244.mixer.channels,
        recordingMode: sess244.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    expect(html144).toContain('var(--case-cap-dark)');
    expect(html144).toContain('var(--case-cap-dark-orange)');
    expect(html144).toContain('var(--case-cap-grey)');
    expect(html144).toContain('var(--case-cap-green)');
    expect(html144).toContain('var(--case-fader-line)');
    expect(html144).toContain('BAXANDALL');
    expect(html144).toContain('PATCH EXT');
    expect(html144).toContain('grid-cols-[1fr_auto_1fr]');
    expect(html144).toContain('h-[110px]');
    expect(html144).toContain('w-[28px] h-[24px]');
    expect(html144).toContain('width:29px;height:29px');
    expect(html144).toContain('width:25px;height:25px');
    expect(html144).toContain('data-testid="channel-1-mute-btn"');
    expect(html144).toContain('data-testid="channel-1-solo-btn"');
    expect(html144).toContain('w-[18px] h-[16px]');
    expect(html144).toContain('>M</button>');
    expect(html144).toContain('>S</button>');
    expect(html144).not.toContain('>MUTE</button>');
    expect(html144).not.toContain('>SOLO</button>');

    const htmlMutedSolo = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: { ...sess244.mixer.channels[0], mute: true, solo: true },
        allChannels: sess244.mixer.channels,
        recordingMode: sess244.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(htmlMutedSolo).toContain('data-testid="channel-1-mute-btn" aria-pressed="true"');
    expect(htmlMutedSolo).toContain('data-testid="channel-1-solo-btn" aria-pressed="true"');

    expect(html244).toContain('var(--case-cap-red)');
    expect(html244).toContain('var(--case-cap-amber)');
    expect(html244).toContain('var(--case-cap-navy)');
    expect(html244).toContain('var(--case-cap-green)');
    expect(html244).toContain('var(--case-cap-dark-blue)');
    expect(html244).toContain('var(--case-fader-line)');
    expect(html244).not.toContain('var(--case-cap-dark-orange)');
    expect(html244).not.toContain('var(--case-cap-grey)');
    expect(html244).toContain('PARAMÉTRICO');
    expect(html244).toContain('ACCESS INS');
    expect(html244).toContain('data-bypass="true"');
    expect(html244).toContain('case-select-bypass');

    const htmlActiveInsert = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess244.mixer.channels[0],
        allChannels: sess244.mixer.channels,
        recordingMode: sess244.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'vca-compressor',
        inputInsertSlot: {
          id: 'slot-ch1-access',
          label: 'CH 1 · Access Insert',
          processorType: 'vca-compressor',
          bypassed: false,
          params: {},
        },
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(htmlActiveInsert).toContain('data-testid="channel-1-insert-select" data-bypass="false"');
  });

  it('define negro plástico satinado, desplegables grises / gris oscuro en bypass y tokens propios para .chassis-teac-144 y .chassis-tascam-244', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

    const tascamMatch = css.match(/:root,\s*\.chassis-tascam-244\s*\{([\s\S]*?)\n\}/);
    expect(tascamMatch).not.toBeNull();
    const tascamBlock = tascamMatch?.[1] ?? '';
    expect(tascamBlock).toContain('--case-faceplate: #22252c;');
    expect(tascamBlock).toContain('--case-btn-bg: #6b5f52;');
    expect(tascamBlock).toContain('--case-select-bg: #5a606d;');
    expect(tascamBlock).toContain('--case-select-bypass-bg: #363a44;');
    expect(tascamBlock).toContain('--case-fader-cap: #383c44;');
    expect(tascamBlock).toContain('--case-fader-cap-master: #cd3124;');
    expect(tascamBlock).toContain('--case-fader-line: #e56d18;');
    expect(tascamBlock).toContain('--case-fader-line-master: #140c05;');

    const teacMatch = css.match(/\.chassis-teac-144\s*\{([\s\S]*?)\n\}/);
    expect(teacMatch).not.toBeNull();
    const teacBlock = teacMatch?.[1] ?? '';
    expect(teacBlock).toContain('--case-faceplate: #22252c;');
    expect(teacBlock).toContain('--case-btn-bg: #6b5f52;');
    expect(teacBlock).toContain('--case-fader-cap: #383c44;');
    expect(teacBlock).toContain('--case-fader-cap-master: #cd3124;');
    expect(teacBlock).toContain('--case-fader-line: #e56d18;');
    expect(teacBlock).toContain('--case-fader-line-master: #140c05;');

    expect(css).toContain('--case-cap-dark-orange: #b54508;');
    expect(css).toContain('--case-cap-grey: #828a96;');
    expect(css).toContain('--case-cap-green: #1e7a46;');
    expect(css).toContain('--case-cap-navy: #0e2444;');
    expect(css).toContain('--case-cap-dark-blue: #1e4b8a;');
    expect(css).toContain('.case-select.case-select-bypass');

    const tascam246Match = css.match(/\.chassis-tascam-246\s*\{([\s\S]*?)\n\}/);
    expect(tascam246Match).not.toBeNull();
    const tascam246Block = tascam246Match?.[1] ?? '';
    expect(tascam246Block).toContain('--case-faceplate: #1c1f27;');
    expect(tascam246Block).toContain('--case-btn-bg: #232730;');
    expect(tascam246Block).toContain('--case-fader-cap: #252933;');
    expect(tascam246Block).toContain('--case-fader-cap-master: #cd3124;');
    expect(tascam246Block).toContain('--case-cap-red: #cc3426;');
    expect(tascam246Block).toContain('--case-cap-amber: #e58624;');
    expect(tascam246Block).toContain('--case-cap-light-grey: #b4bcc6;');
    expect(tascam246Block).toContain('--case-cap-green: #207d48;');
    expect(tascam246Block).toContain('--case-cap-navy: #142a4f;');
    expect(tascam246Block).toContain('--case-cap-dark: #434a57;');
  });

  it('mantiene timeline neutro cuando no hay señal y pinta únicamente segmentos con audio real', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine.resetToDemoCassette();
    const snapDemo = engine.getSnapshot();

    const htmlDemo = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snapDemo.cassette,
        transport: snapDemo.session.transport,
        reelGeometry: snapDemo.reelGeometry,
        tracks: snapDemo.session.tracks,
        signalActivity: snapDemo.trackSignalActivity,
        hardwareConfig: snapDemo.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );

    // La demo tiene señal segmentada en las pistas (múltiples segmentos separados por silencios reales)
    expect(htmlDemo).toContain('data-testid="timeline-track-1-seg"');
    expect(htmlDemo).toContain('data-testid="timeline-track-4-seg"');

    const htmlNeutral = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snapDemo.cassette,
        transport: snapDemo.session.transport,
        reelGeometry: snapDemo.reelGeometry,
        tracks: snapDemo.session.tracks,
        signalActivity: EMPTY_TRACK_SIGNAL_ACTIVITY,
        hardwareConfig: snapDemo.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );

    expect(htmlNeutral).toContain('data-testid="timeline-track-1"');
    expect(htmlNeutral).toContain('data-active-segments="0"');
    expect(htmlNeutral).not.toContain('data-testid="timeline-track-1-seg"');
    expect(htmlNeutral).toContain('sm:grid-cols-[225px_1fr]');
    expect(htmlNeutral).toContain('max-w-[196px]');

    const engine244 = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const snap244 = engine244.getSnapshot();
    const htmlCassette244 = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snap244.cassette,
        transport: snap244.session.transport,
        reelGeometry: snap244.reelGeometry,
        tracks: snap244.session.tracks,
        signalActivity: snap244.trackSignalActivity,
        hardwareConfig: snap244.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );
    expect(htmlCassette244).toContain('sm:grid-cols-[225px_1fr]');
    expect(htmlCassette244).toContain('max-w-[196px]');

    const htmlTransport244 = renderToStaticMarkup(
      React.createElement(TransportPanel244, {
        transport: snap244.session.transport,
        pedalArmed: snap244.pedalArmed,
        recordingError: null,
        hardwareConfig: snap244.hardwareConfig,
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onRecordReady: vi.fn(),
        onRecordOrPunchIn: vi.fn(),
      })
    );
    expect(htmlTransport244).toContain('grid-cols-6');
    expect(htmlTransport244).toContain('transport-key');

    engine244.dispose();
    engine.dispose();
  });

  it('expone las 7 formulaciones Type II y Type I en CassetteBay244 y CassetteSessionDialog con acento SVG y aviso EQ 120→70µs', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });

    engine.setCassetteFormulation('sony-chf');
    const snapFerric = engine.getSnapshot();
    const htmlBayFerric = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snapFerric.cassette,
        transport: snapFerric.session.transport,
        reelGeometry: snapFerric.reelGeometry,
        tracks: snapFerric.session.tracks,
        signalActivity: snapFerric.trackSignalActivity,
        hardwareConfig: snapFerric.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );

    expect(htmlBayFerric).toContain('data-testid="cassette-formulation-select"');
    for (const id of SELECTABLE_TAPE_FORMULATIONS) {
      expect(htmlBayFerric).toContain(`value="${id}"`);
      expect(htmlBayFerric).toContain(TAPE_PROFILES[id].shortName);
    }
    expect(htmlBayFerric).toContain('SONY CHF · TYPE I 120µs');
    expect(htmlBayFerric).toContain('I · 120→70µs');
    expect(htmlBayFerric).toContain(TAPE_PROFILES['sony-chf'].labelAccent);
    expect(htmlBayFerric).not.toContain('TEAC 144');
    expect(htmlBayFerric).not.toContain('TASCAM 244');

    engine.setCassetteFormulation('scotch-master-ii');
    const snapCrO2 = engine.getSnapshot();
    const htmlBayCrO2 = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snapCrO2.cassette,
        transport: snapCrO2.session.transport,
        reelGeometry: snapCrO2.reelGeometry,
        tracks: snapCrO2.session.tracks,
        signalActivity: snapCrO2.trackSignalActivity,
        hardwareConfig: snapCrO2.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );
    expect(htmlBayCrO2).toContain('SCOTCH MASTER II · TYPE II 70µs');
    expect(htmlBayCrO2).toContain('II · 70µs');
    expect(htmlBayCrO2).toContain(TAPE_PROFILES['scotch-master-ii'].labelAccent);

    const htmlDialog = renderToStaticMarkup(
      React.createElement(CassetteSessionDialog, {
        open: true,
        currentSession: snapCrO2.session,
        currentCassette: snapCrO2.cassette,
        hardwareConfig: snapCrO2.hardwareConfig,
        getCurrentCassetteBundle: () => engine.getCassetteBundle(),
        exportCurrentCassetteJson: () => engine.exportPortableCassetteJson(),
        onClose: vi.fn(),
        onInsertNewBlankCassette: vi.fn(),
        onInsertCassetteBundle: vi.fn(),
        onLoadFullSession: vi.fn(),
        onResetToDemo: vi.fn(),
      })
    );
    expect(htmlDialog).toContain('data-testid="new-cassette-formulation-select"');
    for (const id of SELECTABLE_TAPE_FORMULATIONS) {
      expect(htmlDialog).toContain(`value="${id}"`);
    }

    engine.dispose();
  });
});
