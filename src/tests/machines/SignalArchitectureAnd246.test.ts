import { describe, expect, it } from 'vitest';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  resolveSignalArchitecture,
  validateSessionSignalArchitecture,
} from '../../machines/MachineHardwareConfig';
import {
  listRegisteredMachines,
  resolveMachineHardwareConfig,
} from '../../machines/MachineRegistry';

describe('Separación de Arquitectura: Mixer Channels vs Recorder Tracks vs Playback vs Outputs', () => {
  it('define SignalArchitectureSpec consistente para los 8 portaestudios registrados', () => {
    const machines = listRegisteredMachines().filter((m) => m.implementationStatus === 'full-dsp');
    expect(machines.length).toBe(8);

    for (const entry of machines) {
      const { hardwareConfig } = resolveMachineHardwareConfig(entry.machineId);
      const arch = resolveSignalArchitecture(hardwareConfig);
      expect(arch.mixerChannels).toBe(hardwareConfig.controls.channelCount);
      expect(arch.recorderTracks).toBe(hardwareConfig.controls.trackCount);
      expect(arch.playbackChannels).toBeGreaterThanOrEqual(arch.recorderTracks);
      expect(arch.masterOutputs).toBeGreaterThanOrEqual(2);
    }
  });

  it('CATSAM 246 separa estrictamente 6 canales de consola frente a 4 pistas físicas de grabación', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });
    const snap = engine.getSnapshot();

    expect(snap.signalArchitecture.mixerChannels).toBe(6);
    expect(snap.signalArchitecture.recorderTracks).toBe(4);
    expect(snap.signalArchitecture.playbackChannels).toBe(4);
    expect(snap.signalArchitecture.masterOutputs).toBe(2);
    expect(snap.signalArchitecture.auxSends).toBe(2);
    expect(snap.signalArchitecture.auxReturns).toBe(2);

    expect(snap.session.mixer.channels.length).toBe(6);
    expect(snap.session.tracks.length).toBe(4);

    // Modificar canales 5 y 6 (solo línea/submix) no crea pistas físicas 5 ni 6
    const ch5 = snap.session.mixer.channels[4];
    const ch6 = snap.session.mixer.channels[5];
    engine.updateChannel(4, { ...ch5, fader: 0.85, pan: -0.5, inputSelect: 'line' });
    engine.updateChannel(5, { ...ch6, fader: 0.75, pan: 0.5, inputSelect: 'line' });

    const after = engine.getSnapshot();
    expect(after.session.tracks.length).toBe(4);
    expect(after.session.mixer.channels[4].fader).toBeCloseTo(0.85, 5);
    expect(after.session.mixer.channels[5].fader).toBeCloseTo(0.75, 5);

    const validation = validateSessionSignalArchitecture(
      after.session,
      after.hardwareConfig
    );
    expect(validation.valid).toBe(true);
    expect(validation.mixerOnlyChannels).toEqual([5, 6]);

    engine.dispose();
  });
});
