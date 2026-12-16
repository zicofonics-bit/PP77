// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  CASE_FUTURE_CONTROLLER_PROFILE,
  CaseMidiControllerBridge,
  type CaseMidiEngineActions,
} from '../../midi/MidiControllerBridge';
import { MidiControllerDialog } from '../../ui/dialogs/MidiControllerDialog';

function createMinimalUiActions(): CaseMidiEngineActions {
  return {
    getChannelCount: () => 2,
    getChannelState: () => ({
      fader: 0.5,
      pan: 0,
      mute: false,
      solo: false,
      auxGain: 0,
      trimDb: 0,
      eqLowMidGainDb: 0,
      eqMidHighGainDb: 0,
      recArmed: false,
    }),
    setChannelFader: vi.fn(),
    setChannelPan: vi.fn(),
    setChannelMute: vi.fn(),
    setChannelSolo: vi.fn(),
    setChannelAux1: vi.fn(),
    setChannelAux2: vi.fn(),
    setChannelTrimDb: vi.fn(),
    setChannelEqLowGainDb: vi.fn(),
    setChannelEqHighGainDb: vi.fn(),
    toggleChannelRecArm: vi.fn(),
    setMasterFader: vi.fn(),
    setAuxReturnGain: vi.fn(),
    setPhonesLevel: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    rewind: vi.fn(),
    fastForward: vi.fn(),
    zeroReturn: vi.fn(),
    startRecord: vi.fn(),
    togglePunch: vi.fn(),
  };
}

describe('MidiControllerDialog — Configuración UI sin hardware conectado', () => {
  it('permite configurar asignaciones, pickup/immediate, curvas y perfiles sin hardware conectado', () => {
    const bridge = new CaseMidiControllerBridge(createMinimalUiActions());
    bridge.activateProfile(CASE_FUTURE_CONTROLLER_PROFILE.id);

    const onUpsert = vi.fn((entry) => bridge.upsertMapping(entry));
    const onSetTakeover = vi.fn((m) => bridge.setDefaultTakeoverMode(m));
    const onSaveProfile = vi.fn((name) => bridge.saveCurrentAsProfile(name));

    render(
      React.createElement(MidiControllerDialog, {
        open: true,
        machineName: 'Fostex X-15',
        midiStatus: bridge.getStatus(),
        assignableTargets: bridge.listAssignableTargets(),
        onClose: vi.fn(),
        onConnectMidi: vi.fn(),
        onDisconnectMidi: vi.fn(),
        onSelectInputPort: vi.fn(),
        onSelectOutputPort: vi.fn(),
        onToggleFeedback: vi.fn(),
        onSyncFeedback: vi.fn(),
        onSetDefaultTakeoverMode: onSetTakeover,
        onSetAutoMatchProfiles: vi.fn(),
        onSetBankSize: vi.fn(),
        onActivateProfile: vi.fn(),
        onSaveAsProfile: onSaveProfile,
        onDeleteProfile: vi.fn(),
        onResetDefaultMappings: vi.fn(),
        onExportPersistedConfig: () => bridge.exportPersistenceState(),
        onImportPersistedConfig: vi.fn(),
        onMidiLearn: vi.fn(),
        onUpsertMapping: onUpsert,
        onUpdateMappingCalibration: vi.fn(),
        onRemoveMapping: vi.fn(),
      })
    );

    expect(screen.getByTestId('midi-config-dialog')).toBeTruthy();
    expect(screen.getByText(/SIN HARDWARE CONECTADO|WEB MIDI NO SOPORTADO/i)).toBeTruthy();
    expect(screen.getByText(/sysex: false/i)).toBeTruthy();
    expect(screen.getByText(/protección anti-bucle activa/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId('midi-takeover-pickup-btn'));
    expect(onSetTakeover).toHaveBeenCalledWith('pickup');

    const assignBtns = screen.getAllByRole('button', { name: /Asignar|Editar/i });
    fireEvent.click(assignBtns[0]);
    expect(screen.getByTestId('midi-manual-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('midi-manual-save-btn'));
    expect(onUpsert).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('midi-save-profile-btn'));
    expect(onSaveProfile).toHaveBeenCalledTimes(1);
  });
});
