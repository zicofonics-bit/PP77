// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { TASCAM_246_HARDWARE_CONFIG } from '../../machines/tascam246/Tascam246Config';
import { createCassetteState } from '../../cassette/Cassette';
import {
  CaseAutomationState,
  createDefaultAutomationState,
  upsertAutomationPoint,
} from '../../session/CaseAutomation';
import { createInitialSessionForMachine } from '../../session/Session';
import { CaseAutomationDialog } from '../../ui/automation/CaseAutomationDialog';

afterEach(() => {
  cleanup();
});

describe('CaseAutomationDialog UI — Modos, Curvas, Edición de Puntos, Regiones y Catálogo por Máquina', () => {
  it('muestra catálogo auténtico de CATE 144 (sin frecuencias variables EQ) y permite cambiar los 5 modos', () => {
    let autoState: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    const session = createInitialSessionForMachine({
      id: 'ui-144',
      cassetteId: 'cas-144',
      machineId: 'teac-144',
    });
    const cassette = createCassetteState({
      id: 'cas-144',
      label: 'Test 144',
      hardwareConfig: TEAC_144_HARDWARE_CONFIG,
      lengthCode: 'C-60',
    });

    const renderDialog = () => (
      <CaseAutomationDialog
        open
        automation={autoState}
        session={session}
        cassette={cassette}
        hardwareConfig={TEAC_144_HARDWARE_CONFIG}
        onClose={() => {}}
        onSetAutomationEnabled={(en) => {
          autoState = { ...autoState, enabled: en };
        }}
        onSetAutomationMode={(m) => {
          autoState = { ...autoState, globalMode: m };
        }}
        onSetAutomationTouch={() => {}}
        onUpsertAutomationPoint={(target, pos, val) => {
          autoState = upsertAutomationPoint(autoState, target, pos, val);
        }}
        onRemoveAutomationPoint={() => {}}
        onClearAutomationLane={() => {}}
        onSetAutomationLaneConfig={() => {}}
        onReplaceAutomationState={(next) => {
          autoState = next;
        }}
      />
    );

    const { rerender } = render(renderDialog());

    const laneSelect = screen.getByTestId('auto-lane-select') as HTMLSelectElement;
    const optionValues = Array.from(laneSelect.options).map((o) => o.value);
    expect(optionValues).toContain('ch:1:fader');
    expect(optionValues).toContain('ch:1:eqLowMidGainDb');
    expect(optionValues).not.toContain('ch:1:eqLowMidFreqHz');
    expect(optionValues).not.toContain('ch:1:eqMidHighFreqHz');
    expect(optionValues).not.toContain('ch:1:aux2Gain');

    for (const mode of ['off', 'read', 'write', 'touch', 'latch'] as const) {
      fireEvent.click(screen.getByTestId(`auto-mode-${mode}-btn`));
      expect(autoState.globalMode).toBe(mode);
    }

    // Capturar punto y editar numéricamente posición y valor
    fireEvent.click(screen.getByTestId('auto-capture-point-btn'));
    rerender(renderDialog());

    expect(autoState.lanes[0]?.points.length).toBe(1);
    const ptRow = screen.getByText(/0\.000 m/);
    fireEvent.click(ptRow);

    const posInput = screen.getByTestId('auto-point-pos-input') as HTMLInputElement;
    fireEvent.change(posInput, { target: { value: '0.65' } });
    rerender(renderDialog());

    const valInput = screen.getByTestId('auto-point-value-input') as HTMLInputElement;
    fireEvent.change(valInput, { target: { value: '0.82' } });
    rerender(renderDialog());

    expect(autoState.lanes[0]?.points[0].positionMeters).toBeCloseTo(0.65, 2);
    expect(autoState.lanes[0]?.points[0].value).toBeCloseTo(0.82, 2);
  });

  it('permite seleccionar región temporal, copiar/pegar entre canales compatibles y rechaza destinos incompatibles', () => {
    let autoState: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    autoState = upsertAutomationPoint(autoState, 'ch:1:fader', 0.2, 0.25);
    autoState = upsertAutomationPoint(autoState, 'ch:1:fader', 0.8, 0.9);

    const session = createInitialSessionForMachine({
      id: 'ui-246',
      cassetteId: 'cas-246',
      machineId: 'tascam-246',
    });
    const cassette = createCassetteState({
      id: 'cas-246',
      label: 'Test 246',
      hardwareConfig: TASCAM_246_HARDWARE_CONFIG,
      lengthCode: 'C-60',
    });

    const renderDialog = () => (
      <CaseAutomationDialog
        open
        automation={autoState}
        session={session}
        cassette={cassette}
        hardwareConfig={TASCAM_246_HARDWARE_CONFIG}
        onClose={() => {}}
        onSetAutomationEnabled={() => {}}
        onSetAutomationMode={() => {}}
        onSetAutomationTouch={() => {}}
        onUpsertAutomationPoint={(target, pos, val) => {
          autoState = upsertAutomationPoint(autoState, target, pos, val);
        }}
        onRemoveAutomationPoint={() => {}}
        onClearAutomationLane={() => {}}
        onSetAutomationLaneConfig={() => {}}
        onReplaceAutomationState={(next) => {
          autoState = next;
        }}
      />
    );

    const { rerender } = render(renderDialog());

    // Duplicar pista ch:1:fader -> ch:2:fader desde el toolbar UI
    fireEvent.change(screen.getByTestId('auto-duplicate-dest-select'), {
      target: { value: 'ch:2:fader' },
    });
    fireEvent.click(screen.getByTestId('auto-duplicate-lane-btn'));
    rerender(renderDialog());

    const ch2Lane = autoState.lanes.find((l) => l.target === 'ch:2:fader');
    expect(ch2Lane?.points.length).toBe(2);
    expect(ch2Lane?.points[1].value).toBeCloseTo(0.9, 2);

    // Cambiar destino de duplicación a un parámetro discreto incompatible (ch:1:mute)
    fireEvent.change(screen.getByTestId('auto-duplicate-dest-select'), {
      target: { value: 'ch:1:mute' },
    });
    rerender(renderDialog());
    expect(screen.getByTestId('auto-compat-warning')).toBeTruthy();
  });
});
