import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getDefaultParamsForRoute } from '../../dsp/effects/UniversalProcessorCatalog';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import {
  clampNumericValue,
  formatFaderDbEditValue,
  formatFaderScaleEditValue,
  formatPanDisplayText,
  formatPanEditValue,
  parseBasicNumericInput,
  parseFaderDbInput,
  parseFaderScaleInput,
  parsePanInput,
  parsePercentToUnit,
} from '../../ui/controls/InlineNumericValue';
import { LinearFader } from '../../ui/controls/LinearFader';
import { RotaryKnob } from '../../ui/controls/RotaryKnob';
import { MasterCuePanel244 } from '../../ui/mixer/MasterCuePanel244';
import { ProcessorEditModal } from '../../ui/routing/ProcessorEditModal';
import { UniversalFxDock } from '../../ui/routing/UniversalFxDock';

describe('Edición numérica por clic y teclado en knobs, faders y parámetros de efectos', () => {
  it('parsea correctamente números, comas decimales, prefijos kHz, porcentajes, panorama y dB de fader', () => {
    expect(parseBasicNumericInput('12')).toBe(12);
    expect(parseBasicNumericInput('-6,5 dB')).toBeCloseTo(-6.5, 4);
    expect(parseBasicNumericInput('1.2k')).toBe(1200);
    expect(parseBasicNumericInput('2,5 kHz')).toBe(2500);
    expect(parseBasicNumericInput('240 ms')).toBe(240);
    expect(parseBasicNumericInput('')).toBeNull();
    expect(parseBasicNumericInput('abc')).toBeNull();

    expect(parsePercentToUnit('75')).toBeCloseTo(0.75, 4);
    expect(parsePercentToUnit('115%')).toBeCloseTo(1.15, 4);
    expect(parsePercentToUnit('0')).toBe(0);

    expect(formatPanEditValue(0)).toBe('C');
    expect(formatPanEditValue(-0.5)).toBe('L5');
    expect(formatPanEditValue(0.8)).toBe('R8');
    expect(formatPanDisplayText(-0.5)).toBe('L5');
    expect(parsePanInput('c')).toBe(0);
    expect(parsePanInput('L5')).toBeCloseTo(-0.5, 4);
    expect(parsePanInput('R7.5')).toBeCloseTo(0.75, 4);
    expect(parsePanInput('-4')).toBeCloseTo(-0.4, 4);
    expect(parsePanInput('10')).toBe(1);

    expect(formatFaderDbEditValue(0)).toBe('-∞');
    expect(formatFaderDbEditValue(0.7)).toBe('0.0');
    expect(parseFaderDbInput('-∞')).toBe(0);
    expect(parseFaderDbInput('-inf')).toBe(0);
    expect(parseFaderDbInput('-80')).toBe(0);
    expect(parseFaderDbInput('0')).toBeCloseTo(0.7, 4);
    expect(parseFaderDbInput('-6')).toBeCloseTo(0.7 * Math.pow(10, -6 / 36), 4);
    expect(parseFaderDbInput('+10')).toBe(1);

    expect(formatFaderScaleEditValue(0)).toBe('0');
    expect(formatFaderScaleEditValue(0.7)).toBe('7');
    expect(formatFaderScaleEditValue(0.55)).toBe('5.5');
    expect(formatFaderScaleEditValue(1)).toBe('10');
    expect(parseFaderScaleInput('0')).toBe(0);
    expect(parseFaderScaleInput('7')).toBeCloseTo(0.7, 4);
    expect(parseFaderScaleInput('5,5')).toBeCloseTo(0.55, 4);
    expect(parseFaderScaleInput('10')).toBe(1);
    expect(parseFaderScaleInput('15')).toBe(1);
    expect(parseFaderScaleInput('-2')).toBe(0);

    expect(clampNumericValue(150, 0, 120)).toBe(120);
    expect(clampNumericValue(-20, -10, 10)).toBe(-10);
  });

  it('renderiza disparadores clicables de edición por teclado en RotaryKnob, LinearFader, ProcessorEditModal, MasterCuePanel244 y UniversalFxDock', () => {
    const knobHtml = renderToStaticMarkup(
      React.createElement(RotaryKnob, {
        label: 'FX A',
        value: 0.5,
        min: 0,
        max: 1.2,
        defaultValue: 0,
        formatValue: (v) => `${Math.round(v * 100)}%`,
        onChange: vi.fn(),
      })
    );
    expect(knobHtml).toContain('Clic para escribir · Doble clic para restablecer');
    expect(knobHtml).toContain('title="Clic para escribir valor"');
    expect(knobHtml).toContain('>50%<');

    const faderHtml = renderToStaticMarkup(
      React.createElement(LinearFader, {
        label: 'CH 1',
        value: 0.7,
        defaultValue: 0,
        compact: true,
        onChange: vi.fn(),
      })
    );
    expect(faderHtml).toContain('Clic para escribir (0 a 10) · Doble clic para restablecer');
    expect(faderHtml).toContain('Clic para escribir valor (0 a 10)');
    expect(faderHtml).toContain('>7.0<');

    const modalHtml = renderToStaticMarkup(
      React.createElement(ProcessorEditModal, {
        open: true,
        slot: {
          id: 'slot-vb2',
          label: 'BOSS VB-2 Vibrato (1982)',
          processorType: 'boss-vb2',
          bypassed: false,
          params: { rateHz: 4.5, depthMs: 1.4, riseSec: 0.1, mix: 0.6 },
        },
        target: {
          slotId: 'slot-ce2',
          routeLabel: 'CANAL 1 · INSERT INPUT (MONO)',
          routeKind: 'insert',
        },
        onUpdateSlotParams: vi.fn(),
        onClose: vi.fn(),
      })
    );
    expect(modalHtml).toContain('data-testid="fx-editor-wetdry-value"');
    expect(modalHtml).toContain('WET 60%');
    expect(modalHtml).toContain('data-testid="fx-editor-param-rateHz-value"');
    expect(modalHtml).toContain('data-testid="fx-editor-param-depthMs-value"');

    const masterHtml = renderToStaticMarkup(
      React.createElement(MasterCuePanel244, {
        monitoringMode: 'remix',
        masterFader: 0.7,
        auxReturnGain: 0.25,
        auxLoopback: false,
        phonesLevel: 0.5,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        masterFxA: {
          id: 'slot-fx1-reverb',
          label: 'Spring Reverb',
          processorType: 'spring-reverb',
          bypassed: false,
          params: getDefaultParamsForRoute('spring-reverb', 'parallel-fx'),
        },
        masterFxB: null,
        masterFxAReturn: {
          id: 'return-1',
          label: 'RTN 1',
          sourceBusId: 'fx-bus-1',
          destinationNodeId: 'master-bus',
          channelFormat: 'stereo',
          volume: 0.85,
          pan: 0,
          mute: false,
          solo: false,
          chainBypassed: false,
          insertSlotIds: [],
        },
        masterFxBReturn: null,
        onChangeMasterFxProcessor: vi.fn(),
        onToggleMasterFxBypass: vi.fn(),
        onEditMasterFx: vi.fn(),
        onUpdateMasterFxReturn: vi.fn(),
        onChangeMonitoringMode: vi.fn(),
        onChangeMasterFader: vi.fn(),
        onChangeAuxReturnGain: vi.fn(),
        onToggleAuxLoopback: vi.fn(),
        onChangePhonesLevel: vi.fn(),
      })
    );
    expect(masterHtml).toContain('data-testid="master-fxa-return-value"');
    expect(masterHtml).toContain('>85%<');
    expect(masterHtml).toContain('>7.0<');

    const routing = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const dockHtml = renderToStaticMarkup(
      React.createElement(UniversalFxDock, {
        routing,
        machineProfile: TASCAM_244_CAPABILITIES,
        selectedTarget: 'sends',
        defaultExpanded: true,
        onSelectTarget: vi.fn(),
        onChangeRouting: vi.fn(),
        onUpdateSlotParams: vi.fn(),
        onUpdateConnectionParams: vi.fn(),
        onUpdateReturnState: vi.fn(),
        onEditSlot: vi.fn(),
        onOpenAdvancedMatrix: vi.fn(),
      })
    );
    expect(dockHtml).toContain('title="Clic para escribir % (0 a 140%)"');
    expect(dockHtml).toContain('title="Clic para escribir panorama (L10..C..R10)"');
  });
});
