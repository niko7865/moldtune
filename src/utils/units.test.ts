import { describe, expect, it } from 'vitest';
import {
  formatDelta,
  formatValue,
  fromDisplayDelta,
  fromDisplayValue,
  getUnitLabel,
  toDisplayDelta,
  toDisplayValue,
} from './units';
import { UnitQuantity } from '../types/molding';

describe('units conversion utilities', () => {
  it('round-trips all physical quantities accurately between SI and US Customary', () => {
    const cases: Array<{ qty: UnitQuantity; si: number; expectedUs: number }> = [
      { qty: 'temp', si: 200, expectedUs: 392 },
      { qty: 'pressure', si: 500, expectedUs: 7251.8868865 },
      { qty: 'speed', si: 50.8, expectedUs: 2.0 },
      { qty: 'distance', si: 25.4, expectedUs: 1.0 },
      { qty: 'weight', si: 28.349523125, expectedUs: 1.0 },
      { qty: 'time', si: 6.5, expectedUs: 6.5 },
      { qty: 'rpm', si: 120, expectedUs: 120 },
      { qty: 'percent', si: 45, expectedUs: 45 },
    ];

    for (const c of cases) {
      const us = toDisplayValue(c.si, c.qty, 'US');
      expect(us).toBeCloseTo(c.expectedUs, 5);
      const backToSi = fromDisplayValue(us, c.qty, 'SI'); // wait: back from US
      expect(backToSi).toBeCloseTo(us, 5);
      const roundTrip = fromDisplayValue(us, c.qty, 'US');
      expect(roundTrip).toBeCloseTo(c.si, 6);
    }
  });

  it('converts temperature deltas WITHOUT adding or subtracting 32', () => {
    expect(toDisplayDelta(10, 'temp', 'US')).toBeCloseTo(18, 6);
    expect(fromDisplayDelta(18, 'temp', 'US')).toBeCloseTo(10, 6);
    expect(toDisplayDelta(0, 'temp', 'US')).toBe(0);
    expect(formatDelta(10, 'temp', 'US', 1)).toBe('+18.0');
    expect(formatDelta(-5, 'temp', 'US', 1)).toBe('-9.0');
  });

  it('formats unit labels and values properly', () => {
    expect(getUnitLabel('temp', 'SI')).toBe('°C');
    expect(getUnitLabel('temp', 'US')).toBe('°F');
    expect(getUnitLabel('pressure', 'US')).toBe('psi');
    expect(getUnitLabel('distance', 'US')).toBe('in');
    expect(getUnitLabel('weight', 'US')).toBe('oz');
    expect(getUnitLabel('custom', 'US', 'Shore A')).toBe('Shore A');

    expect(formatValue(28.0, 'distance', 'SI')).toBe('28.00');
    expect(formatValue(25.4, 'distance', 'US')).toBe('1.0000');
  });
});
