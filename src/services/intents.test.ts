import { describe, expect, it } from 'vitest';
import { parseCopilotIntent } from './intents';

describe('charging copilot workflow intents', () => {
  it('keeps radius and availability filters together', () => {
    expect(parseCopilotIntent('Show available chargers within 5 km')).toEqual({
      type: 'FILTER_STATIONS', radiusKm: 5, fastOnly: false, availableOnly: true,
    });
  });

  it('keeps fast and available filters together without a radius', () => {
    expect(parseCopilotIntent('Show available fast chargers')).toEqual({
      type: 'FILTER_STATIONS', fastOnly: true, availableOnly: true,
    });
  });

  it('preserves the existing single-filter actions', () => {
    expect(parseCopilotIntent('Show fast chargers')).toEqual({ type: 'FILTER_FAST' });
    expect(parseCopilotIntent('Show available chargers')).toEqual({ type: 'FILTER_AVAILABLE' });
    expect(parseCopilotIntent('Find chargers within 5 km')).toEqual({ type: 'FILTER_5KM' });
  });
});
