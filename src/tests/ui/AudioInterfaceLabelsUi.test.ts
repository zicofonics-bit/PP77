import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { AudioEngine, type MediaDevicesLike } from '../../engine/AudioEngine';
import { TASCAM_246_HARDWARE_CONFIG } from '../../machines/tascam246/Tascam246Config';
import { FOSTEX_250_HARDWARE_CONFIG } from '../../machines/fostex250/Fostex250Config';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createInitialSessionForMachine } from '../../session/Session';
import { ClarionRackView } from '../../ui/clarion5500/ClarionRackView';
import { CutecMr402ConsoleView } from '../../ui/cutecMr402/CutecMr402ConsoleView';
import { ConnectionDiagnosticDialog } from '../../ui/dialogs/ConnectionDiagnosticDialog';
import { FostexX15ConsoleView } from '../../ui/fostexX15/FostexX15ConsoleView';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { YamahaRb30RackView } from '../../ui/yamahaMt44/YamahaRb30RackView';
import {
  createDefaultMm30SessionState,
  type Mm30SessionState,
} from '../../machines/yamahaMt44/Mm30MixerUnit';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

describe('UI de reconocimiento de interfaces, etiquetas AudioBox GO, genéricos y edición persistente en los 8 modelos', () => {
  it('renderiza nombres descriptivos AudioBox GO, genéricos y etiquetas personalizadas en ChannelStrip244, vistas dedicadas (MT44, Clarion, X-15, MR402) y ConnectionDiagnosticDialog', async () => {
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });

    try {
      const mockMediaDevices: MediaDevicesLike = {
        enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => [
          {
            deviceId: 'audiobox-go-usb',
            groupId: 'grp-go',
            kind: 'audioinput' as const,
            label: 'PreSonus AudioBox GO',
            toJSON: () => ({}),
          },
          {
            deviceId: 'scarlett-4i4',
            groupId: 'grp-scarlett',
            kind: 'audioinput' as const,
            label: 'Focusrite Scarlett 4i4 USB',
            toJSON: () => ({}),
          },
        ]),
        getUserMedia: vi.fn(async () => {
          throw new Error('No auto getUserMedia expected');
        }),
      };

      const engine = new AudioEngine(undefined, {
        machineId: 'teac-144',
        mediaDevices: mockMediaDevices,
      });
      await engine.refreshAudioInputDevices();
      const baseDevices = engine.listAudioInputDevices();
      const goDev = baseDevices.find((d) => d.deviceId === 'audiobox-go-usb')!;
      expect(goDev.profileId).toBe('presonus-audiobox-go');
      expect(goDev.physicalInputs?.map((p) => p.label)).toEqual([
        '1 AudioBox GO - Mic/Line',
        '2 AudioBox GO - Line',
      ]);

      // 1) Consola compartida (ChannelStrip244: teac-144, tascam-244, tascam-246, fostex-250)
      for (const [machineId, hw] of [
        ['teac-144', TEAC_144_HARDWARE_CONFIG],
        ['tascam-244', TASCAM_244_HARDWARE_CONFIG],
        ['tascam-246', TASCAM_246_HARDWARE_CONFIG],
        ['fostex-250', FOSTEX_250_HARDWARE_CONFIG],
      ] as const) {
        const sess = createInitialSessionForMachine({
          id: `ui-${machineId}`,
          cassetteId: `cas-${machineId}`,
          machineId,
        });
        const ch1 = {
          ...sess.mixer.channels[0],
          inputSelect: 'mic-line' as const,
          audioInputDeviceId: 'audiobox-go-usb',
          audioInputChannel: 2,
        };
        const html = renderToStaticMarkup(
          React.createElement(ChannelStrip244, {
            channelIndex: 0,
            state: ch1,
            allChannels: [ch1, ...sess.mixer.channels.slice(1)],
            recordingMode: sess.recordingMode,
            availablePhysicalInputs: 4,
            audioInputDevices: baseDevices,
            inputMeter: createIdleStageMeterTelemetry(),
            accessInsert: 'bypass',
            overloadLedLit: false,
            isArmedForRec: false,
            isActivelyRecording: false,
            hasRecordedAudio: false,
            hardwareConfig: hw,
            onChange: vi.fn(),
            onAccessInsertChange: vi.fn(),
            onImportAudioFile: vi.fn(),
          })
        );
        expect(html).toContain('1 AudioBox GO - Mic/Line');
        expect(html).toContain('2 AudioBox GO - Line');
        expect(html).toContain('data-source="EF 2"');
      }

      // 2) Personalizar etiqueta en entrada 2 y verificar en las 4 arquitecturas dedicadas + diálogo de diagnóstico
      engine.setDeviceInputCustomLabel(goDev.deviceSignature!, 2, 'Bajo DI (Sala)');
      const updatedDevices = engine.listAudioInputDevices();

      // Yamaha MT44
      engine.selectMachine('yamaha-mt44');
      const mt44Snap = engine.getSnapshot();
      const mt44Ext = engine.getYamahaMt44Extension();
      const mm30State = (mt44Ext.mm30 ?? createDefaultMm30SessionState()) as Mm30SessionState;
      mm30State.channels[0] = {
        ...mm30State.channels[0],
        inputSource: 'mic-line',
        audioInputDeviceId: 'audiobox-go-usb',
        audioInputChannel: 2,
      };
      mt44Ext.mm30 = mm30State as unknown as Record<string, unknown>;
      const mt44Channels = mt44Snap.session.mixer.channels.map((ch, idx) =>
        idx === 0
          ? {
              ...ch,
              inputSelect: 'mic-line' as const,
              audioInputDeviceId: 'audiobox-go-usb',
              audioInputChannel: 2,
            }
          : ch
      );
      const mt44Html = renderToStaticMarkup(
        React.createElement(YamahaRb30RackView, {
          extension: mt44Ext,
          primaryCassette: mt44Snap.cassette,
          transport: mt44Snap.session.transport,
          telemetry: mt44Snap.telemetry,
          channels: mt44Channels,
          audioInputDevices: updatedDevices,
          availablePhysicalInputs: 2,
          micConnected: true,
          inputSignalLevels: [0, 0, 0, 0],
          onUpdateExtension: vi.fn(),
          onChannelAudioInputChange: vi.fn(),
          onDetectAudioDevices: vi.fn(),
          onTriggerSynthNote: vi.fn(),
          onPlay: vi.fn(),
          onStop: vi.fn(),
          onPause: vi.fn(),
          onRecord: vi.fn(),
          onRecordReady: vi.fn(),
          onRewind: vi.fn(),
          onFastForward: vi.fn(),
          onZeroReturn: vi.fn(),
          onResetCounter: vi.fn(),
          onSetPitch: vi.fn(),
          onSetZeroReturnMode: vi.fn(),
          onSetPhonesLevel: vi.fn(),
        })
      );
      expect(mt44Html).toContain('1 AudioBox GO - Mic/Line');
      expect(mt44Html).toContain('Bajo DI (Sala)');

      // Clarion XD-5500 + XA-5500
      engine.selectMachine('clarion-5500');
      const clarionSnap = engine.getSnapshot();
      const clarionExt = engine.getClarion5500Extension();
      clarionExt.xa5500.channels[0] = {
        ...clarionExt.xa5500.channels[0],
        inputSource: 'mic-line',
      };
      const clarionChannels = clarionSnap.session.mixer.channels.map((ch, idx) =>
        idx === 0
          ? {
              ...ch,
              inputSelect: 'mic-line' as const,
              audioInputDeviceId: 'audiobox-go-usb',
              audioInputChannel: 1,
            }
          : ch
      );
      const clarionHtml = renderToStaticMarkup(
        React.createElement(ClarionRackView, {
          extension: clarionExt,
          primaryCassette: clarionSnap.cassette,
          secondaryCassette: engine.getSecondaryCassetteState(),
          transport: clarionSnap.session.transport,
          telemetry: clarionSnap.telemetry,
          channels: clarionChannels,
          audioInputDevices: updatedDevices,
          availablePhysicalInputs: 2,
          hasTestSynthChannel: false,
          micConnected: true,
          connectedDeviceSummary: 'PreSonus AudioBox GO',
          onUpdateExtension: vi.fn(),
          onDispatchStereoDeckCommand: vi.fn(),
          onInsertNewBlankSecondaryCassette: vi.fn(),
          onExportSecondaryCassetteJson: vi.fn(() => null),
          onImportSecondaryCassetteBundle: vi.fn(() => ({ ok: true })),
          onChannelAudioInputChange: vi.fn(),
          onDetectAudioDevices: vi.fn(),
          onTriggerSynthNote: vi.fn(),
          onImportAudioFile: vi.fn(),
          onPlay: vi.fn(),
          onStop: vi.fn(),
          onPause: vi.fn(),
          onRecord: vi.fn(),
          onRecordReady: vi.fn(),
          onRewind: vi.fn(),
          onFastForward: vi.fn(),
          onZeroReturn: vi.fn(),
          onResetCounter: vi.fn(),
          onSetMemory: vi.fn(),
          onClearMemory: vi.fn(),
          onSearchMemory: vi.fn(),
          onSeekMeters: vi.fn(),
          onSetPhonesLevel: vi.fn(),
          onOpenCassetteDialog: vi.fn(),
        })
      );
      expect(clarionHtml).toContain('1 AudioBox GO - Mic/Line');
      expect(clarionHtml).toContain('Bajo DI (Sala)');

      // Fostex X-15
      engine.selectMachine('fostex-x15');
      const x15Snap = engine.getSnapshot();
      const x15Ext = engine.getFostexX15Extension();
      x15Ext.channels[0] = {
        ...x15Ext.channels[0],
        inputSelect: 'mic',
        audioInputDeviceId: 'audiobox-go-usb',
        audioInputChannel: 2,
      };
      const x15Html = renderToStaticMarkup(
        React.createElement(FostexX15ConsoleView, {
          extension: x15Ext,
          cassette: x15Snap.cassette,
          transport: x15Snap.session.transport,
          reelGeometry: x15Snap.reelGeometry,
          telemetry: x15Snap.telemetry,
          channels: x15Snap.session.mixer.channels,
          tracks: x15Snap.session.tracks,
          audioInputDevices: updatedDevices,
          availablePhysicalInputs: 2,
          hasTestSynthChannel: false,
          micConnected: true,
          connectedDeviceSummary: 'PreSonus AudioBox GO',
          inputSignalLevels: [0, 0],
          recordingError: null,
          onUpdateExtension: vi.fn(),
          onChannelAudioInputChange: vi.fn(),
          onDetectAudioDevices: vi.fn(),
          onTriggerSynthNote: vi.fn(),
          onImportTrackFile: vi.fn(),
          onPlay: vi.fn(),
          onStop: vi.fn(),
          onPause: vi.fn(),
          onRecord: vi.fn(),
          onRecordReady: vi.fn(),
          onRewind: vi.fn(),
          onFastForward: vi.fn(),
          onResetCounter: vi.fn(),
          onSetPitch: vi.fn(),
          onSetPhonesLevel: vi.fn(),
          onSeekMeters: vi.fn(),
          onOpenCassetteDialog: vi.fn(),
        })
      );
      expect(x15Html).toContain('1 AudioBox GO - Mic/Line');
      expect(x15Html).toContain('Bajo DI (Sala)');

      // Cutec MR402
      engine.selectMachine('cutec-mr402');
      const cutecSnap = engine.getSnapshot();
      const cutecExt = engine.getCutecMr402Extension();
      cutecExt.channels[0] = {
        ...cutecExt.channels[0],
        audioInputDeviceId: 'audiobox-go-usb',
        audioInputChannel: 2,
      };
      const cutecHtml = renderToStaticMarkup(
        React.createElement(CutecMr402ConsoleView, {
          extension: cutecExt,
          cassette: cutecSnap.cassette,
          transport: cutecSnap.session.transport,
          reelGeometry: cutecSnap.reelGeometry,
          telemetry: cutecSnap.telemetry,
          tracks: cutecSnap.session.tracks,
          audioInputDevices: updatedDevices,
          availablePhysicalInputs: 2,
          micConnected: true,
          connectedDeviceSummary: 'PreSonus AudioBox GO',
          inputSignalLevels: [0, 0, 0, 0],
          recordingError: null,
          onUpdateExtension: vi.fn(),
          onChannelAudioInputChange: vi.fn(),
          onDetectAudioDevices: vi.fn(),
          onTriggerSynthNote: vi.fn(),
          onImportTrackFile: vi.fn(),
          onPressRecordOnly: vi.fn(),
          onPressPlayAndRecord: vi.fn(),
          onToggleRemotePunch: vi.fn(),
          onEjectCassette: vi.fn(),
          onPlay: vi.fn(),
          onStop: vi.fn(),
          onPause: vi.fn(),
          onRewind: vi.fn(),
          onFastForward: vi.fn(),
          onResetCounter: vi.fn(),
          onSetPitch: vi.fn(),
          onSetMasterFader: vi.fn(),
          onSetPhonesLevel: vi.fn(),
          onSeekMeters: vi.fn(),
          onOpenCassetteDialog: vi.fn(),
        })
      );
      expect(cutecHtml).toContain('1 AudioBox GO - Mic/Line');
      expect(cutecHtml).toContain('Bajo DI (Sala)');

      // Diálogo de Diagnóstico y Etiquetas Editables
      engine.selectMachine('teac-144');
      await engine.setChannelAudioInput(0, 'audiobox-go-usb', 2);
      const diagHtml = renderToStaticMarkup(
        React.createElement(ConnectionDiagnosticDialog, {
          open: true,
          diagnostics: engine.getConnectionDiagnostics(),
          onClose: vi.fn(),
          onRefresh: vi.fn(),
          onConnectAudioDevice: vi.fn(),
          onUpdateInputCustomLabel: vi.fn(),
          onResetInputCustomLabels: vi.fn(),
        })
      );
      expect(diagHtml).toContain('PERFIL VERIFICADO');
      expect(diagHtml).toContain('PreSonus AudioBox GO');
      expect(diagHtml).toContain('1 AudioBox GO - Mic/Line');
      expect(diagHtml).toContain('Bajo DI (Sala)');
      expect(diagHtml).toContain('Restaurar');
      expect(diagHtml).toContain('Focusrite Scarlett 4i4 USB');
      expect(diagHtml).toContain('GENÉRICO');

      engine.dispose();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  }, 30000);
});
