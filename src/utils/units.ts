import { UnitQuantity, UnitSystem } from '../types/molding';

const BAR_TO_PSI = 14.503773773;
const INCH_IN_MM = 25.4;
const OUNCE_IN_GRAMS = 28.349523125;

export function getUnitLabel(
  quantity: UnitQuantity,
  system: UnitSystem,
  customUnit?: string
): string {
  if (quantity === 'custom') {
    return customUnit?.trim() || 'unit';
  }
  if (system === 'SI') {
    switch (quantity) {
      case 'temp':
        return '°C';
      case 'pressure':
        return 'bar';
      case 'speed':
        return 'mm/s';
      case 'distance':
        return 'mm';
      case 'time':
        return 's';
      case 'weight':
        return 'g';
      case 'rpm':
        return 'rpm';
      case 'percent':
        return '%';
    }
  } else {
    switch (quantity) {
      case 'temp':
        return '°F';
      case 'pressure':
        return 'psi';
      case 'speed':
        return 'in/s';
      case 'distance':
        return 'in';
      case 'time':
        return 's';
      case 'weight':
        return 'oz';
      case 'rpm':
        return 'rpm';
      case 'percent':
        return '%';
    }
  }
}

/** Convert a canonical SI value to the requested display unit system. */
export function toDisplayValue(
  siValue: number,
  quantity: UnitQuantity,
  system: UnitSystem
): number {
  if (!Number.isFinite(siValue) || system === 'SI') return siValue;
  switch (quantity) {
    case 'temp':
      return (siValue * 9) / 5 + 32;
    case 'pressure':
      return siValue * BAR_TO_PSI;
    case 'speed':
      return siValue / INCH_IN_MM;
    case 'distance':
      return siValue / INCH_IN_MM;
    case 'weight':
      return siValue / OUNCE_IN_GRAMS;
    case 'time':
    case 'rpm':
    case 'percent':
    case 'custom':
    default:
      return siValue;
  }
}

/** Convert a user-entered display value back to canonical SI storage. */
export function fromDisplayValue(
  displayValue: number,
  quantity: UnitQuantity,
  system: UnitSystem
): number {
  if (!Number.isFinite(displayValue) || system === 'SI') return displayValue;
  switch (quantity) {
    case 'temp':
      return ((displayValue - 32) * 5) / 9;
    case 'pressure':
      return displayValue / BAR_TO_PSI;
    case 'speed':
      return displayValue * INCH_IN_MM;
    case 'distance':
      return displayValue * INCH_IN_MM;
    case 'weight':
      return displayValue * OUNCE_IN_GRAMS;
    case 'time':
    case 'rpm':
    case 'percent':
    case 'custom':
    default:
      return displayValue;
  }
}

/** Convert a difference/tolerance/step from canonical SI to display units (no +32 offset for temp!). */
export function toDisplayDelta(
  siDelta: number,
  quantity: UnitQuantity,
  system: UnitSystem
): number {
  if (!Number.isFinite(siDelta) || system === 'SI') return siDelta;
  switch (quantity) {
    case 'temp':
      return (siDelta * 9) / 5;
    case 'pressure':
      return siDelta * BAR_TO_PSI;
    case 'speed':
      return siDelta / INCH_IN_MM;
    case 'distance':
      return siDelta / INCH_IN_MM;
    case 'weight':
      return siDelta / OUNCE_IN_GRAMS;
    case 'time':
    case 'rpm':
    case 'percent':
    case 'custom':
    default:
      return siDelta;
  }
}

/** Convert a difference/tolerance/step from display units back to canonical SI. */
export function fromDisplayDelta(
  displayDelta: number,
  quantity: UnitQuantity,
  system: UnitSystem
): number {
  if (!Number.isFinite(displayDelta) || system === 'SI') return displayDelta;
  switch (quantity) {
    case 'temp':
      return (displayDelta * 5) / 9;
    case 'pressure':
      return displayDelta / BAR_TO_PSI;
    case 'speed':
      return displayDelta * INCH_IN_MM;
    case 'distance':
      return displayDelta * INCH_IN_MM;
    case 'weight':
      return displayDelta * OUNCE_IN_GRAMS;
    case 'time':
    case 'rpm':
    case 'percent':
    case 'custom':
    default:
      return displayDelta;
  }
}

export function getDecimals(quantity: UnitQuantity, system: UnitSystem): number {
  if (system === 'SI') {
    switch (quantity) {
      case 'temp':
        return 1;
      case 'pressure':
        return 0;
      case 'speed':
        return 1;
      case 'distance':
        return 2;
      case 'time':
        return 2;
      case 'weight':
        return 2;
      case 'rpm':
        return 0;
      case 'percent':
        return 1;
      case 'custom':
        return 2;
    }
  } else {
    switch (quantity) {
      case 'temp':
        return 1;
      case 'pressure':
        return 0;
      case 'speed':
        return 2;
      case 'distance':
        return 4;
      case 'time':
        return 2;
      case 'weight':
        return 3;
      case 'rpm':
        return 0;
      case 'percent':
        return 1;
      case 'custom':
        return 2;
    }
  }
}

export function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function formatValue(
  siValue: number,
  quantity: UnitQuantity,
  system: UnitSystem,
  decimalsOverride?: number
): string {
  if (!Number.isFinite(siValue)) return '—';
  const decimals = decimalsOverride ?? getDecimals(quantity, system);
  const converted = toDisplayValue(siValue, quantity, system);
  return roundToDecimals(converted, decimals).toFixed(decimals);
}

export function formatDelta(
  siDelta: number,
  quantity: UnitQuantity,
  system: UnitSystem,
  decimalsOverride?: number
): string {
  if (!Number.isFinite(siDelta)) return '—';
  const decimals = decimalsOverride ?? getDecimals(quantity, system);
  const converted = toDisplayDelta(siDelta, quantity, system);
  const rounded = roundToDecimals(converted, decimals);
  if (Math.abs(rounded) < Math.pow(10, -(decimals + 1))) {
    return (0).toFixed(decimals);
  }
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(decimals)}`;
}
