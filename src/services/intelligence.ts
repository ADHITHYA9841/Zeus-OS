export type StationCandidate = {
  id: string;
  name: string;
  travelMinutes: number;
  queueMinutes: number;
  occupiedPorts: number;
  totalPorts: number;
  gridStress: number;
  available: boolean;
  predictedArrivalSoc: number;
  trafficDelayMinutes?: number;
  chargingMinutes?: number;
  inboundReservations?: number;
  queueKnown?: boolean;
  occupancyKnown?: boolean;
  inboundReservationsKnown?: boolean;
  gridStressKnown?: boolean;
};

export type AllocationWeights = {
  travel: number;
  queue: number;
  utilization: number;
  gridStress: number;
};

export type StationRecommendation = StationCandidate & {
  score: number;
  totalTripMinutes: number;
  capacityDemandRatio: number | null;
  explanation: string;
};

const DEFAULT_WEIGHTS: AllocationWeights = {
  travel: 0.35,
  queue: 0.3,
  utilization: 0.2,
  gridStress: 0.15,
};

function finiteNonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite, non-negative number`);
  }
  return value;
}

/** M/D/c-style queue-wait approximation from the ZEUS method; λ and μ use the same time unit. */
export function estimateQueueWaitMinutes(
  arrivalRatePerHour: number,
  serviceRatePerChargerPerHour: number,
  chargers: number,
): number {
  const lambda = finiteNonNegative(arrivalRatePerHour, 'Arrival rate');
  const mu = finiteNonNegative(serviceRatePerChargerPerHour, 'Service rate');
  if (!Number.isInteger(chargers) || chargers < 1) {
    throw new RangeError('Charger count must be a positive integer');
  }
  if (mu === 0) return lambda === 0 ? 0 : Infinity;
  const utilization = lambda / (chargers * mu);
  if (utilization >= 1) return Infinity;
  if (utilization === 0) return 0;
  const waitHours = (utilization / (1 - utilization)) * (1 / (2 * chargers * mu)) * (1 + utilization);
  return waitHours * 60;
}

/** Current SOC is a percentage; route energy is a percentage-point estimate. */
export function predictArrivalSoc(currentSoc: number, routeEnergyPercent: number): number {
  finiteNonNegative(routeEnergyPercent, 'Route energy');
  if (!Number.isFinite(currentSoc) || currentSoc < 0 || currentSoc > 100) {
    throw new RangeError('Current SOC must be between 0 and 100');
  }
  return Math.max(0, currentSoc - routeEnergyPercent);
}

/** Estimate route energy from distance, elevation, traffic delay, and an EV profile. */
export function estimateRouteEnergyKwh(input: {
  distanceKm: number;
  consumptionWhPerKm: number;
  trafficDelayMinutes?: number;
  auxiliaryPowerKw?: number;
  elevationGainMeters?: number;
  vehicleMassKg?: number;
  drivetrainEfficiency?: number;
  regenerativeEfficiency?: number;
}): number {
  const distance = finiteNonNegative(input.distanceKm, 'Route distance');
  const consumption = finiteNonNegative(input.consumptionWhPerKm, 'Vehicle consumption');
  const delay = finiteNonNegative(input.trafficDelayMinutes ?? 0, 'Traffic delay');
  const auxiliary = finiteNonNegative(input.auxiliaryPowerKw ?? 0, 'Auxiliary power');
  const elevation = finiteNonNegative(input.elevationGainMeters ?? 0, 'Elevation gain');
  const mass = finiteNonNegative(input.vehicleMassKg ?? 2000, 'Vehicle mass');
  const drivetrain = input.drivetrainEfficiency ?? 0.9;
  const regenerative = input.regenerativeEfficiency ?? 0.6;
  if (drivetrain <= 0 || drivetrain > 1 || regenerative < 0 || regenerative > 1) {
    throw new RangeError('Drivetrain and regenerative efficiencies must be between 0 and 1');
  }
  const tractionKwh = distance * consumption / 1000;
  const auxiliaryKwh = auxiliary * delay / 60;
  const uphillKwh = (mass * 9.80665 * elevation / 3_600_000) * (1 - regenerative) / drivetrain;
  return tractionKwh + auxiliaryKwh + uphillKwh;
}

export function predictArrivalSocFromEnergy(currentSoc: number, batteryCapacityKwh: number, routeEnergyKwh: number): number {
  finiteNonNegative(routeEnergyKwh, 'Route energy');
  if (!Number.isFinite(currentSoc) || currentSoc < 0 || currentSoc > 100) {
    throw new RangeError('Current SOC must be between 0 and 100');
  }
  if (!Number.isFinite(batteryCapacityKwh) || batteryCapacityKwh <= 0) {
    throw new RangeError('Battery capacity must be greater than zero');
  }
  return Math.max(0, currentSoc - routeEnergyKwh / batteryCapacityKwh * 100);
}

/** Lower scores are better; input dimensions are normalized against the candidate set. */
export function rankStations(
  candidates: StationCandidate[],
  emergencyReserveSoc = 15,
  weights: AllocationWeights = DEFAULT_WEIGHTS,
): StationRecommendation[] {
  if (!Number.isFinite(emergencyReserveSoc) || emergencyReserveSoc < 0 || emergencyReserveSoc > 100) {
    throw new RangeError('Emergency reserve must be between 0 and 100');
  }
  const weightValues = Object.values(weights);
  if (weightValues.some((value) => !Number.isFinite(value) || value < 0) || weightValues.reduce((a, b) => a + b, 0) <= 0) {
    throw new RangeError('Allocation weights must be finite, non-negative, and have a positive total');
  }
  const suitable = candidates.filter((station) => {
    finiteNonNegative(station.travelMinutes, 'Travel time');
    finiteNonNegative(station.queueMinutes, 'Queue time');
    finiteNonNegative(station.occupiedPorts, 'Occupied ports');
    if (!Number.isFinite(station.totalPorts) || station.totalPorts <= 0 || station.occupiedPorts > station.totalPorts) {
      throw new RangeError(`Station ${station.id} has invalid port capacity`);
    }
    if (!Number.isFinite(station.gridStress) || station.gridStress < 0 || station.gridStress > 1) {
      throw new RangeError(`Station ${station.id} grid stress must be between 0 and 1`);
    }
    return station.available && station.predictedArrivalSoc >= emergencyReserveSoc;
  });
  const maxima = {
    time: Math.max(1, ...suitable.map((s) => s.travelMinutes + (s.trafficDelayMinutes ?? 0) + (s.chargingMinutes ?? 0))),
    queue: Math.max(1, ...suitable.filter((s) => s.queueKnown !== false).map((s) => s.queueMinutes)),
    utilization: Math.max(1, ...suitable.filter((s) => s.occupancyKnown !== false && s.inboundReservationsKnown !== false).map((s) => (s.occupiedPorts + (s.inboundReservations ?? 0)) / s.totalPorts)),
    gridStress: Math.max(1, ...suitable.filter((s) => s.gridStressKnown !== false).map((s) => s.gridStress)),
  };
  const weightTotal = weightValues.reduce((a, b) => a + b, 0);
  return suitable.map((station) => {
    const totalTripMinutes = station.travelMinutes + (station.trafficDelayMinutes ?? 0) + (station.chargingMinutes ?? 0);
    const hasCapacityData = station.occupancyKnown !== false && station.inboundReservationsKnown !== false;
    const capacityDemandRatio = hasCapacityData ? (station.occupiedPorts + (station.inboundReservations ?? 0)) / station.totalPorts : null;
    const factors = [
      { weight: weights.travel, value: totalTripMinutes / maxima.time, known: true },
      { weight: weights.queue, value: station.queueMinutes / maxima.queue, known: station.queueKnown !== false },
      { weight: weights.utilization, value: (capacityDemandRatio ?? 0) / maxima.utilization, known: hasCapacityData },
      { weight: weights.gridStress, value: station.gridStress / maxima.gridStress, known: station.gridStressKnown !== false },
    ];
    const activeWeight = factors.reduce((sum, factor) => sum + (factor.known ? factor.weight : 0), 0);
    const score = activeWeight > 0 ? factors.reduce((sum, factor) => sum + (factor.known ? factor.weight * factor.value : 0), 0) / activeWeight : Infinity;
    const queueText = station.queueKnown === false ? 'queue not reported' : `${station.queueMinutes} min estimated queue`;
    const capacityText = capacityDemandRatio === null ? 'capacity demand not reported' : `${Math.round((1 - Math.min(1, capacityDemandRatio)) * 100)}% capacity remaining`;
    const gridText = station.gridStressKnown === false ? 'grid stress not reported' : `${Math.round(station.gridStress * 100)}% grid stress`;
    return {
      ...station,
      score,
      totalTripMinutes,
      capacityDemandRatio,
      explanation: `${totalTripMinutes.toFixed(0)} min estimated travel and charging, ${queueText}, ${capacityText}, ${gridText}, ${Math.round(station.predictedArrivalSoc)}% battery on arrival.`,
    };
  }).sort((a, b) => a.score - b.score);
}
