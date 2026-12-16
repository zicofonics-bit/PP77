import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createIdleChannelTripleMeterTelemetry,
  createIdleStageMeterTelemetry,
} from '../../dsp/metering/ChannelMeter';
import { createIdleTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createInitialTascam244Session } from '../../session/Session';
import {
  ChannelInputLedMeter,
  computeLedMeterState,
} from '../../ui/meters/ChannelInputLedMeter';
import { MasterOutputLedMeter } from '../../ui/meters/MasterOutputLedMeter';
import {
  MeterBridge244,
  resolveAutoStageForChannel,
} from '../../ui/meters/MeterBridge244';
import { VuMeter } from '../../ui/meters/VuMeter';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../../ui/mixer/MasterCuePanel244';

describe('Fase 2 & Fase 3 UI: Medidores LED INPUT por canal y VU RECORD/TAPE PB sin VU INPUT', () => {
  it('calcula correctamente escala dBFS, encendido LED y CLIP en ChannelInputLedMeter', () => {
    const silent = computeLedMeterState(createIdleStageMeterTelemetry());
    expect(silent.clipLit).toBe(false);
    expect(silent.segments.every((s) => !s.lit && !s.peakHold)).toBe(true);

    // 0 VU nominal (-20 dBFS pico interno -> instant = 1.0, peak = 1.0)
    const zeroVu = computeLedMeterState({
      instant: 1.0,
      vu: 1.0,
      peak: 1.0,
      clip: false,
    });
    expect(zeroVu.clipLit).toBe(false);
    expect(zeroVu.segments.find((s) => s.id === '-20')?.lit).toBe(true);
    expect(zeroVu.segments.find((s) => s.id === '-14')?.lit).toBe(false);
    expect(zeroVu.segments.find((s) => s.id === 'clip')?.lit).toBe(false);

    // -6 dBFS (instant = 5.0, peak = 5.0)
    const hot = computeLedMeterState({
      instant: 5.0,
      vu: 4.2,
      peak: 5.0,
      clip: false,
    });
    expect(hot.clipLit).toBe(false);
    expect(hot.segments.find((s) => s.id === '-6')?.lit).toBe(true);
    expect(hot.segments.find((s) => s.id === '-3')?.lit).toBe(false);

    // Pico retenido superior al nivel instantáneo
    const transientPeak = computeLedMeterState({
      instant: 0.2,
      vu: 0.3,
      peak: 5.0,
      clip: false,
    });
    expect(transientPeak.segments.find((s) => s.id === '-6')?.peakHold).toBe(true);
    expect(transientPeak.segments.find((s) => s.id === '-6')?.lit).toBe(false);

    // Saturación CLIP
    const clipping = computeLedMeterState({
      instant: 10.0,
      vu: 8.5,
      peak: 10.5,
      clip: true,
    });
    expect(clipping.clipLit).toBe(true);
    expect(clipping.segments.find((s) => s.id === 'clip')?.lit).toBe(true);
  });

  it('renderiza medidor LED INPUT al costado de cada fader mostrando entrada física asignada y CLIP independiente de RECORD', () => {
    const sess = createInitialTascam244Session({ id: 'ui-test-1', cassetteId: 'cas-ui-1' });
    const ch1 = {
      ...sess.mixer.channels[0],
      inputSelect: 'line' as const,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 1 as const,
      fader: 0, // Fader abajo no anula el medidor INPUT LED
    };
    const ch2 = {
      ...sess.mixer.channels[1],
      inputSelect: 'line' as const,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 2 as const,
      fader: 0.75,
    };

    const htmlCh1 = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: ch1,
        allChannels: [ch1, ch2, sess.mixer.channels[2], sess.mixer.channels[3]],
        recordingMode: 'sync',
        availablePhysicalInputs: 2,
        inputMeter: { instant: 1.0, vu: 1.0, peak: 1.0, clip: false },
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    expect(htmlCh1).toContain('data-testid="channel-1-input-led-meter"');
    expect(htmlCh1).toContain('data-source="EF 1"');
    expect(htmlCh1).toContain('data-clip="false"');
    expect(htmlCh1).toContain('role="slider"');
    expect(htmlCh1).toContain('INPUT');
    expect(htmlCh1).toContain('0VU');
    expect(htmlCh1).toContain('-40');
    expect(htmlCh1).toContain('OL');
    expect(htmlCh1).not.toContain('MON OFF');
    expect(htmlCh1).not.toContain('MON ON');
    expect(htmlCh1).not.toContain('MON VOL');
    expect(htmlCh1).not.toContain('>CH<');
    expect(htmlCh1).not.toContain('>IN<');
    expect(htmlCh1).not.toContain('>CINTA<');
    expect(htmlCh1).not.toContain('Activar grabación canal');
    expect(htmlCh1).not.toContain('GRABAR');
    expect(htmlCh1).not.toContain('REC ARMADO');
    expect(htmlCh1).toContain('L → P1');
    expect(htmlCh1).toContain('L → P3');
    expect(htmlCh1).toContain('R → P2');
    expect(htmlCh1).toContain('R → P4');

    const htmlFourCh = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: ch1,
        allChannels: [ch1, ch2, sess.mixer.channels[2], sess.mixer.channels[3]],
        recordingMode: 'four-channel',
        availablePhysicalInputs: 2,
        inputMeter: { instant: 1.0, vu: 1.0, peak: 1.0, clip: false },
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: true,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(htmlFourCh).not.toContain('Activar grabación canal');
    expect(htmlFourCh).not.toContain('GRABAR');
    expect(htmlFourCh).toContain('Armar pista directa canal 1');
    expect(htmlFourCh).toContain('DIRECTO → P1');

    // Con saturación CLIP en CH 2 (EF 2)
    const htmlLedClip = renderToStaticMarkup(
      React.createElement(ChannelInputLedMeter, {
        channelNumber: 2,
        initialMeter: { instant: 10.0, vu: 9.0, peak: 10.2, clip: true },
        sourceLabel: 'EF 2',
      })
    );
    expect(htmlLedClip).toContain('data-testid="channel-2-input-led-meter"');
    expect(htmlLedClip).toContain('data-source="EF 2"');
    expect(htmlLedClip).toContain('data-clip="true"');
    expect(htmlLedClip).toContain('CLIP');
  });

  it('elimina los VU meters de INPUT de MeterBridge244 y conserva RECORD y TAPE PB', () => {
    const sess = createInitialTascam244Session({ id: 'ui-test-2', cassetteId: 'cas-ui-2' });
    const triple = createIdleChannelTripleMeterTelemetry();
    triple.input = { instant: 2.0, vu: 2.0, peak: 2.0, clip: false };
    triple.record = { instant: 0.8, vu: 0.75, peak: 0.9, clip: false };
    triple.tapePlayback = { instant: 0, vu: 0, peak: 0, clip: false };

    // resolveAutoStageForChannel nunca debe devolver 'input'
    const autoExt = resolveAutoStageForChannel(
      0,
      triple,
      { ...sess.mixer.channels[0], inputSelect: 'line' },
      'STOP',
      false
    );
    expect(autoExt.stageId).not.toBe('input');
    expect(autoExt.stageId).toBe('record');

    const autoRec = resolveAutoStageForChannel(
      0,
      triple,
      { ...sess.mixer.channels[0], inputSelect: 'line' },
      'RECORD',
      true
    );
    expect(autoRec.stageId).toBe('record');
    expect(autoRec.badge).toBe('REC');

    const triplePb = createIdleChannelTripleMeterTelemetry();
    triplePb.tapePlayback = { instant: 1.0, vu: 1.0, peak: 1.0, clip: false };
    const autoPb = resolveAutoStageForChannel(
      0,
      triplePb,
      { ...sess.mixer.channels[0], inputSelect: 'tape' },
      'PLAY',
      false
    );
    expect(autoPb.stageId).toBe('tapePlayback');
    expect(autoPb.badge).toBe('PB');

    const tel = createIdleTelemetrySnapshot();
    tel.channelMeters[0] = triple;

    const bridgeChannels = [
      {
        ...sess.mixer.channels[0],
        inputSelect: 'line' as const,
        audioInputDeviceId: 'audiobox-go-usb',
      },
      sess.mixer.channels[1],
      sess.mixer.channels[2],
      sess.mixer.channels[3],
    ] as const;

    const htmlBridge = renderToStaticMarkup(
      React.createElement(MeterBridge244, {
        telemetry: tel,
        dbxEnabled: true,
        recordingMode: 'sync',
        micConnected: false,
        availablePhysicalInputs: 2,
        channels: bridgeChannels,
        transportState: 'STOP',
        onToggleDbx: vi.fn(),
        onChangeRecordingMode: vi.fn(),
        onConnectMicrophone: vi.fn(),
        onTriggerSynthNote: vi.fn(),
      })
    );

    // No debe existir VU meter de INPUT en MeterBridge244
    expect(htmlBridge).not.toContain('>INPUT<');
    expect(htmlBridge).not.toContain('12 VU + dBFS');
    expect(htmlBridge).not.toContain('INPUT LEVEL');
    expect(htmlBridge).not.toContain('· IN<');

    // Sí deben conservarse RECORD y TAPE PB
    expect(htmlBridge).toContain('>RECORD<');
    expect(htmlBridge).toContain('>TAPE PB<');
    expect(htmlBridge).toContain('8 VU + dBFS');
    expect(htmlBridge).toContain('CH 1 · REC');
    expect(htmlBridge).toContain('CH 2 · PB');
  });

  it('mantiene correspondencia exclusiva entre telemetría real en tiempo real, cada LED INPUT (CH1-CH4), CLIP e independencia de RECORD', () => {
    const sess = createInitialTascam244Session({ id: 'ui-realtime-4ch', cassetteId: 'cas-rt-4ch' });
    const ch1 = {
      ...sess.mixer.channels[0],
      inputSelect: 'mic-line' as const,
      trimDb: 6,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 1 as const,
      fader: 0, // fader abajo: INPUT LED debe seguir marcando aunque RECORD caiga a 0
      busLAssign: 1 as const,
      recArmed: true,
    };
    const ch2 = {
      ...sess.mixer.channels[1],
      inputSelect: 'line' as const,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 2 as const,
      fader: 0.7,
    };
    const ch3 = {
      ...sess.mixer.channels[2],
      inputSelect: 'line' as const,
      audioInputDeviceId: 'default',
      audioInputChannel: 3 as const,
      fader: 0.7,
    };
    const ch4 = {
      ...sess.mixer.channels[3],
      inputSelect: 'mic-line' as const,
      audioInputDeviceId: 'default',
      audioInputChannel: 4 as const,
      trimDb: 24,
      fader: 0.7,
    };

    let latestTel = createIdleTelemetrySnapshot();
    const core = new WorkletProcessorCore(48000, (msg) => {
      if (msg.type === 'telemetry') latestTel = msg.telemetry;
    });
    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-244',
      totalLengthMeters: 85,
      channels: [ch1, ch2, ch3, ch4],
      recordingMode: 'four-channel',
      monitoringMode: 'remix',
      dbxEnabled: true,
      masterFader: 0.8,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.5,
      availablePhysicalInputs: 4,
      cassetteProfile: { formulationId: 'tdk-sa', biasOffset: 0.5, coercivityRetention: 1, defects: [] },
      transportSnapshot: sess.transport,
      universalRouting: createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities),
      preserveTape: false,
    });

    const bs = 256;
    const in1 = new Float32Array(bs);
    const in2 = new Float32Array(bs); // silencio en CH2
    const in3 = new Float32Array(bs);
    const in4 = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    for (let b = 0; b < 40; b++) {
      for (let i = 0; i < bs; i++) {
        const t = (b * bs + i) / 48000;
        in1[i] = 0.6 * Math.sin(2 * Math.PI * 440 * t); // +1.5 VU (-18.5 dBFS tras Trim +6 dB) en CH1, sin clip ADC
        in3[i] = 0.15 * Math.sin(2 * Math.PI * 880 * t); // señal baja (~-36 dBFS) en CH3
        in4[i] = 0.95 * Math.sin(2 * Math.PI * 220 * t); // CLIP real (+24 dB Trim) en CH4
      }
      core.process([in1, in2, in3, in4], outL, outR, bs);
    }

    // Exclusividad en telemetría: CH1 en 0 VU, CH2 mudo, CH3 bajo, CH4 clip; RECORD de CH1 en 0 por fader=0
    expect(latestTel.channelMeters[0].input.instant).toBeGreaterThan(0.9);
    expect(latestTel.channelMeters[0].record.instant).toBe(0);
    expect(latestTel.channelMeters[1].input.instant).toBe(0);
    expect(latestTel.channelMeters[2].input.instant).toBeGreaterThan(0.1);
    expect(latestTel.channelMeters[2].input.instant).toBeLessThan(0.25);
    expect(latestTel.channelMeters[3].input.clip).toBe(true);
    expect(latestTel.channelMeters[0].input.clip).toBe(false);

    // Renderizado exclusivo por canal: cada LED refleja únicamente su propio canal y fuente asignada
    const html1 = renderToStaticMarkup(
      React.createElement(ChannelInputLedMeter, {
        channelNumber: 1,
        initialMeter: latestTel.channelMeters[0].input,
        sourceLabel: 'EF 1',
      })
    );
    const html2 = renderToStaticMarkup(
      React.createElement(ChannelInputLedMeter, {
        channelNumber: 2,
        initialMeter: latestTel.channelMeters[1].input,
        sourceLabel: 'EF 2',
      })
    );
    const html3 = renderToStaticMarkup(
      React.createElement(ChannelInputLedMeter, {
        channelNumber: 3,
        initialMeter: latestTel.channelMeters[2].input,
        sourceLabel: 'IN 3',
      })
    );
    const html4 = renderToStaticMarkup(
      React.createElement(ChannelInputLedMeter, {
        channelNumber: 4,
        initialMeter: latestTel.channelMeters[3].input,
        sourceLabel: 'IN 4',
      })
    );

    expect(html1).toContain('data-testid="channel-1-input-led-meter"');
    expect(html1).toContain('data-source="EF 1"');
    expect(html1).toContain('data-clip="false"');
    expect(html1).toContain('data-led-id="-20" data-lit="true"');

    expect(html2).toContain('data-testid="channel-2-input-led-meter"');
    expect(html2).toContain('data-source="EF 2"');
    expect(html2).toContain('data-clip="false"');
    expect(html2).toContain('-∞');

    expect(html3).toContain('data-testid="channel-3-input-led-meter"');
    expect(html3).toContain('data-source="IN 3"');
    expect(html3).toContain('data-clip="false"');

    expect(html4).toContain('data-testid="channel-4-input-led-meter"');
    expect(html4).toContain('data-source="IN 4"');
    expect(html4).toContain('data-clip="true"');
    expect(html4).toContain('CLIP');

    // Al reasignar entradas físicas en CH3 y CH4, los LEDs reflejan la nueva entrada física asignada
    const ch3Ef1 = { ...ch3, audioInputDeviceId: 'audiobox-go-usb', audioInputChannel: 1 as const };
    const ch4Ef2 = { ...ch4, audioInputDeviceId: 'audiobox-go-usb', audioInputChannel: 2 as const };
    const allSwapped = [ch1, ch2, ch3Ef1, ch4Ef2] as const;

    const strip3Html = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 2,
        state: ch3Ef1,
        allChannels: allSwapped,
        recordingMode: 'sync',
        availablePhysicalInputs: 4,
        inputMeter: latestTel.channelMeters[2].input,
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    const strip4Html = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 3,
        state: ch4Ef2,
        allChannels: allSwapped,
        recordingMode: 'sync',
        availablePhysicalInputs: 4,
        inputMeter: latestTel.channelMeters[3].input,
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    expect(strip3Html).toContain('data-testid="channel-3-input-led-meter"');
    expect(strip3Html).toContain('data-source="EF 1"');
    expect(strip4Html).toContain('data-testid="channel-4-input-led-meter"');
    expect(strip4Html).toContain('data-source="EF 2"');
  });

  it('fija el ancho de los VU meters y trunca las lecturas dB para evitar desplazamiento horizontal al oscilar', () => {
    const silentHtml = renderToStaticMarkup(
      React.createElement(VuMeter, {
        label: 'MASTER L',
        level: 0,
        peakLevel: 0,
        peak: false,
        compact: true,
        showNumericReadout: true,
      })
    );
    const hotHtml = renderToStaticMarkup(
      React.createElement(VuMeter, {
        label: 'MASTER L',
        level: 1.45,
        peakLevel: 1.85,
        peak: true,
        compact: true,
        showNumericReadout: true,
      })
    );
    const fullHtml = renderToStaticMarkup(
      React.createElement(VuMeter, {
        label: 'MASTER R',
        level: 0.25,
        peakLevel: 0.4,
        peak: false,
        compact: false,
        showNumericReadout: true,
      })
    );

    expect(silentHtml).toContain('shrink-0 w-[84px]');
    expect(hotHtml).toContain('shrink-0 w-[84px]');
    expect(fullHtml).toContain('shrink-0 w-[114px]');
    expect(silentHtml).toContain('w-full text-center text-[6.5px] font-mono tabular-nums whitespace-nowrap overflow-hidden text-ellipsis');
    expect(hotHtml).toContain('w-full text-center text-[6.5px] font-mono tabular-nums whitespace-nowrap overflow-hidden text-ellipsis');
    expect(silentHtml).toContain('-∞VU·PK-∞');
    expect(hotHtml).toContain('+3.2VU·PK-14.7');
  });

  it('muestra medidor LED estéreo post-fader en el Máster para CATE 144 y CATSAM 244 y obedece al fader Master', () => {
    const idleMeterHtml = renderToStaticMarkup(
      React.createElement(MasterOutputLedMeter, {
        initialMeters: [createIdleStageMeterTelemetry(), createIdleStageMeterTelemetry()],
      })
    );
    expect(idleMeterHtml).toContain('data-testid="master-post-fader-led-meter"');
    expect(idleMeterHtml).toContain('data-meter-mode="post"');
    expect(idleMeterHtml).toContain('data-testid="master-post-fader-led-l"');
    expect(idleMeterHtml).toContain('data-testid="master-post-fader-led-r"');
    expect(idleMeterHtml).toContain('data-testid="master-led-meter-pre-btn"');
    expect(idleMeterHtml).toContain('data-testid="master-led-meter-post-btn"');
    expect(idleMeterHtml).toContain('data-clip="false"');
    expect(idleMeterHtml).toContain('POST L/R');
    expect(idleMeterHtml).toContain('0VU');
    expect(idleMeterHtml).toContain('-∞');

    // Modo PRE muestra initialPreFaderMeters incluso si el post-fader está silencioso
    const preModeHtml = renderToStaticMarkup(
      React.createElement(MasterOutputLedMeter, {
        defaultMode: 'pre',
        initialMeters: [createIdleStageMeterTelemetry(), createIdleStageMeterTelemetry()],
        initialPreFaderMeters: [
          { instant: 1.8, vu: 1.5, peak: 1.8, clip: false },
          { instant: 1.4, vu: 1.2, peak: 1.4, clip: false },
        ],
      })
    );
    expect(preModeHtml).toContain('data-meter-mode="pre"');
    expect(preModeHtml).toContain('PRE L/R');
    expect(preModeHtml).toContain('data-led-id="-20" data-lit="true"');

    const hotLeftOnlyHtml = renderToStaticMarkup(
      React.createElement(MasterOutputLedMeter, {
        initialMeters: [
          { instant: 10.5, vu: 8.5, peak: 10.5, clip: true },
          createIdleStageMeterTelemetry(),
        ],
      })
    );
    expect(hotLeftOnlyHtml).toContain('data-clip="true"');
    expect(hotLeftOnlyHtml).toContain('CLIP');
    const [leftSection, rightSection] = hotLeftOnlyHtml.split('data-testid="master-post-fader-led-r"');
    expect(leftSection).toContain('data-led-id="clip" data-lit="true"');
    expect(rightSection).not.toContain('data-lit="true"');

    // Presencia en MasterCuePanel244 para ambos modelos (CATE 144 y CATSAM 244)
    for (const hw of [TEAC_144_HARDWARE_CONFIG, TASCAM_244_HARDWARE_CONFIG]) {
      const panelHtml = renderToStaticMarkup(
        React.createElement(MasterCuePanel244, {
          monitoringMode: 'remix',
          masterFader: 0.7,
          auxReturnGain: 0,
          auxLoopback: false,
          phonesLevel: 0.5,
          hardwareConfig: hw,
          masterMeters: [
            { instant: 1.0, vu: 1.0, peak: 1.0, clip: false },
            { instant: 1.0, vu: 1.0, peak: 1.0, clip: false },
          ],
          onChangeMonitoringMode: vi.fn(),
          onChangeMasterFader: vi.fn(),
          onChangeAuxReturnGain: vi.fn(),
          onToggleAuxLoopback: vi.fn(),
          onChangePhonesLevel: vi.fn(),
        })
      );
      expect(panelHtml).toContain('data-testid="master-post-fader-led-meter"');
      expect(panelHtml).toContain('POST L/R');
    }

    // Verificación real post-fader en WorkletProcessorCore
    const sess = createInitialTascam244Session({ id: 'master-led-post', cassetteId: 'cas-master-post' });
    const ch1 = {
      ...sess.mixer.channels[0],
      inputSelect: 'mic-line' as const,
      trimDb: 6,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 1 as const,
      fader: 0.7,
      busLAssign: 1 as const,
      busRAssign: 2 as const,
    };

    let latestTel = createIdleTelemetrySnapshot();
    const core = new WorkletProcessorCore(48000, (msg) => {
      if (msg.type === 'telemetry') latestTel = msg.telemetry;
    });

    const universalRouting = createDefaultUniversalRoutingConfig(
      TASCAM_244_HARDWARE_CONFIG.capabilities
    );
    const cassetteProfile = {
      formulationId: 'tdk-sa' as const,
      biasOffset: 0.5,
      coercivityRetention: 1,
      defects: [],
    };

    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-244',
      totalLengthMeters: 85,
      channels: [
        ch1,
        sess.mixer.channels[1],
        sess.mixer.channels[2],
        sess.mixer.channels[3],
      ],
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: true,
      masterFader: 0.7,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.5,
      availablePhysicalInputs: 2,
      cassetteProfile,
      transportSnapshot: sess.transport,
      universalRouting,
      preserveTape: false,
    });

    const bs = 256;
    const in1 = new Float32Array(bs);
    const silent = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    for (let b = 0; b < 35; b++) {
      for (let i = 0; i < bs; i++) {
        in1[i] = 0.6 * Math.sin((2 * Math.PI * 440 * (b * bs + i)) / 48000);
      }
      core.process([in1, silent, silent, silent], outL, outR, bs);
    }
    expect(latestTel.masterMeters[0].instant).toBeGreaterThan(0.1);
    expect(latestTel.masterMeters[1].instant).toBeGreaterThan(0.1);
    expect(latestTel.masterPreFaderMeters[0].instant).toBeGreaterThan(0.1);
    expect(latestTel.masterPreFaderMeters[1].instant).toBeGreaterThan(0.1);
    expect(latestTel.channelMeters[0].input.instant).toBeGreaterThan(0.5);

    // Bajar Master Fader a 0 debe apagar masterMeters (POST) manteniendo activos masterPreFaderMeters (PRE) e INPUT del canal
    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-244',
      totalLengthMeters: 85,
      channels: [
        ch1,
        sess.mixer.channels[1],
        sess.mixer.channels[2],
        sess.mixer.channels[3],
      ],
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: true,
      masterFader: 0,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.5,
      availablePhysicalInputs: 2,
      cassetteProfile,
      transportSnapshot: sess.transport,
      universalRouting,
      preserveTape: true,
    });

    for (let b = 0; b < 45; b++) {
      for (let i = 0; i < bs; i++) {
        in1[i] = 0.6 * Math.sin((2 * Math.PI * 440 * (b * bs + i)) / 48000);
      }
      core.process([in1, silent, silent, silent], outL, outR, bs);
    }
    expect(latestTel.masterMeters[0].instant).toBeLessThan(0.001);
    expect(latestTel.masterMeters[1].instant).toBeLessThan(0.001);
    expect(latestTel.masterPreFaderMeters[0].instant).toBeGreaterThan(0.1);
    expect(latestTel.masterPreFaderMeters[1].instant).toBeGreaterThan(0.1);
    expect(latestTel.channelMeters[0].input.instant).toBeGreaterThan(0.5);
  });

  it('no renderiza display de espectro en MasterCuePanel244 ni expone masterSpectrum en telemetría manteniendo intactos los medidores Master', () => {
    for (const hw of [TEAC_144_HARDWARE_CONFIG, TASCAM_244_HARDWARE_CONFIG]) {
      const panelHtml = renderToStaticMarkup(
        React.createElement(MasterCuePanel244, {
          monitoringMode: 'remix',
          masterFader: 0.7,
          auxReturnGain: 0,
          auxLoopback: false,
          phonesLevel: 0.5,
          hardwareConfig: hw,
          onChangeMonitoringMode: vi.fn(),
          onChangeMasterFader: vi.fn(),
          onChangeAuxReturnGain: vi.fn(),
          onToggleAuxLoopback: vi.fn(),
          onChangePhonesLevel: vi.fn(),
        })
      );
      expect(panelHtml).toContain('BUS MASTER MON');
      expect(panelHtml).toContain('data-testid="master-post-fader-led-meter"');
      expect(panelHtml).not.toContain('data-testid="master-post-fader-spectrum"');
      expect(panelHtml).not.toContain('ESPECTRO POST-MASTER');
      expect(panelHtml).not.toContain('spectrum-bar-');
    }

    const sess = createInitialTascam244Session({ id: 'spec-removed-test', cassetteId: 'cas-spec-removed' });
    const ch1 = {
      ...sess.mixer.channels[0],
      inputSelect: 'mic-line' as const,
      trimDb: 6,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 1 as const,
      fader: 0.7,
      busLAssign: 1 as const,
      busRAssign: 2 as const,
    };

    let latestTel = createIdleTelemetrySnapshot();
    const core = new WorkletProcessorCore(48000, (msg) => {
      if (msg.type === 'telemetry') latestTel = msg.telemetry;
    });

    const universalRouting = createDefaultUniversalRoutingConfig(
      TASCAM_244_HARDWARE_CONFIG.capabilities
    );
    const cassetteProfile = {
      formulationId: 'tdk-sa' as const,
      biasOffset: 0.5,
      coercivityRetention: 1,
      defects: [],
    };

    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-244',
      totalLengthMeters: 85,
      channels: [ch1, sess.mixer.channels[1], sess.mixer.channels[2], sess.mixer.channels[3]],
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: true,
      masterFader: 0.7,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.5,
      availablePhysicalInputs: 2,
      cassetteProfile,
      transportSnapshot: sess.transport,
      universalRouting,
      preserveTape: false,
    });

    const bs = 256;
    const in1 = new Float32Array(bs);
    const silent = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    for (let b = 0; b < 45; b++) {
      for (let i = 0; i < bs; i++) {
        in1[i] = 0.5 * Math.sin((2 * Math.PI * 1100 * (b * bs + i)) / 48000);
      }
      core.process([in1, silent, silent, silent], outL, outR, bs);
    }

    expect('masterSpectrum' in latestTel).toBe(false);
    expect(latestTel.masterMeters[0].instant).toBeGreaterThan(0.1);
  });
});
