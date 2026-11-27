import { describe, expect, it } from 'vitest';
import { estimateQueueWaitMinutes, predictArrivalSoc, rankStations } from './intelligence';

describe('charging intelligence', () => {
  it('returns zero wait for no arrivals and overload for saturated demand', () => {
    expect(estimateQueueWaitMinutes(0, 3, 4)).toBe(0);
    expect(estimateQueueWaitMinutes(12, 3, 4)).toBe(Infinity);
  });
  it('validates queue inputs and reports a finite wait below capacity', () => {
    expect(estimateQueueWaitMinutes(6, 3, 4)).toBeGreaterThan(0);
    expect(() => estimateQueueWaitMinutes(1, 1, 0)).toThrow();
  });
  it('preserves emergency reserve while calculating arrival SOC', () => {
    expect(predictArrivalSoc(64, 22)).toBe(42);
    expect(predictArrivalSoc(15, 30)).toBe(0);
    expect(() => predictArrivalSoc(101, 1)).toThrow();
  });
  it('ranks safe available stations and excludes unavailable or unsafe stations', () => {
    const ranked = rankStations([
      { id:'near', name:'Nearby', travelMinutes:5, queueMinutes:2, occupiedPorts:2, totalPorts:8, gridStress:.2, available:true, predictedArrivalSoc:30 },
      { id:'unsafe', name:'Unsafe', travelMinutes:1, queueMinutes:0, occupiedPorts:0, totalPorts:8, gridStress:0, available:true, predictedArrivalSoc:10 },
      { id:'offline', name:'Offline', travelMinutes:2, queueMinutes:0, occupiedPorts:0, totalPorts:8, gridStress:0, available:false, predictedArrivalSoc:50 },
    ]);
    expect(ranked.map(s=>s.id)).toEqual(['near']);
    expect(ranked[0].explanation).toContain('30% battery on arrival');
  });
});
