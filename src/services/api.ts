export type AvailabilityCounts = {available:number;occupied:number;offline:number;faulty:number;blocked:number};
export type Station = { id:string; name:string; address:string; lat:number; lon:number; totalPorts:number; occupiedPorts:number; powerKw:number; pricePerKwh:number; gridStress:number; active:boolean; queueMinutes:number; queueKnown?:boolean; availabilityKnown?:boolean; availabilityCounts?:AvailabilityCounts; availabilityCountsKnown?:boolean; connectorCountKnown?:boolean; canReserve?:boolean; gridStressKnown?:boolean; inboundReservations?:number; inboundReservationsKnown?:boolean; source?:string; dataProvider?:string|null; updatedAt?:string; distanceKm?:number|null };
export type RouteSummary = { distanceKm:number; travelMinutes:number; trafficDelayMinutes:number; freeFlowMinutes:number|null; source:string; updatedAt:string };
export type Reservation = { id:string; stationId:string; stationName:string; slot:string; energyKwh:number; targetSoc:number; budget:number; cost:number; status:string; createdAt:string };
export type Payment = { id:string; reservationId:string; amount:number; utr:string; status:string; createdAt:string; userId?:string; reviewedAt?:string; reviewedBy?:string; testPayment?:boolean; paymentMethod?:string };
export type Dispute = { id:string; paymentId:string; reason:string; details:string; status:'open'|'in_review'|'resolved'|'rejected'; userId?:string; createdAt:string; updatedAt?:string; updatedBy?:string; paymentReference?:string|null; paymentAmount?:number|null; paymentStatus?:string|null; reservationId?:string|null };
export type ChargingSession = {id:string;userId:string;stationId:string|null;stationName:string;energyKwh:number;startedAt:string;endedAt:string;source:'driver_reported'|'provider_cdr';reviewStatus:'reported'|'verified'|'rejected';createdAt:string;reviewedAt?:string;reviewedBy?:string};
export type Incident = {id:string;userId:string;category:'charger_fault'|'payment_issue'|'other';stationId:string|null;stationName:string|null;paymentId:string|null;details:string;priority:'urgent'|'high'|'normal';status:'open'|'in_review'|'resolved'|'rejected';createdAt:string;updatedAt?:string;updatedBy?:string};
export type Analytics = { stationCount:number|null; activeStations:number|null; totalPorts:number|null; activePorts:number|null; utilization:number|null; activeReservations:number; queueAverage:number|null; gridAlerts:number|null; disputesOpen:number; incidentsOpen:number; paymentRecords:number; paymentsPending:number; chargingSessions:number; energyKwh:number; carbonSavingsKg:number|null; availabilityCounts?:AvailabilityCounts|null; providerConfigured?:boolean; availabilityFeedConfigured?:boolean; stationProvider?:string; stationProviderError?:string|null; searchCenter?:{latitude:number;longitude:number}|null };
export type CarbonFactors = {gridKgPerKwh:number|null;evKmPerKwh:number|null;combustionKgPerKm:number|null};

async function request<T>(url:string, init:RequestInit={}, roleOverride?:'EV_DRIVER'|'MUNICIPAL_OPERATOR'):Promise<T>{
  const role=roleOverride||(window.location.pathname.startsWith('/driver')?'EV_DRIVER':'MUNICIPAL_OPERATOR');
  const token=sessionStorage.getItem(role==='EV_DRIVER'?'zeus-driver-token':'zeus-operator-token');
  const response=await fetch(url,{...init,headers:{'Content-Type':'application/json','X-Zeus-Role':role,'X-Zeus-User':'local-user',...(token?{Authorization:`Bearer ${token}`}:{ }),...init.headers}});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(body.error||`Request failed (${response.status})`);
  return body as T;
}
function savedCoordinates(){try{const raw=localStorage.getItem('zeus-driver-location');if(!raw)return undefined;const value=JSON.parse(raw);if(Number.isFinite(value.latitude)&&value.latitude>=-90&&value.latitude<=90&&Number.isFinite(value.longitude)&&value.longitude>=-180&&value.longitude<=180)return{latitude:value.latitude as number,longitude:value.longitude as number};}catch{/* no browser location selected */}return undefined;}
const eventListeners=new Set<()=>void>();
let sharedEvents:EventSource|null=null;
function subscribe(onChange:()=>void){eventListeners.add(onChange);if(!sharedEvents){sharedEvents=new EventSource('/api/events');const notify=()=>eventListeners.forEach(listener=>listener());sharedEvents.addEventListener('database.changed',notify);sharedEvents.addEventListener('stations.updated',notify);}return()=>{eventListeners.delete(onChange);if(eventListeners.size===0){sharedEvents?.close();sharedEvents=null;}};}
export const api={
  subscribe:(callback:()=>void)=>subscribe(callback),
  health:()=>request<{status:string;mode:string;realtime:string;providers:{stations:string;liveAvailability:boolean;geocoding:string;gemini:boolean}}>('/api/health'),
  config:()=>request<{paymentVpa:string|null;testPaymentsEnabled:boolean;carbonFactors:CarbonFactors;geminiConfigured:boolean;tomtomConfigured:boolean;maptilerKey:string|null;stationProvider:string;availabilityFeedConfigured:boolean;serviceAreaConfigured:boolean;operatorAuthRequired:boolean;operatorAccessConfigured:boolean;localOperatorCredentials:{username:string;password:string}|null}>('/api/config'),
  localOperatorLogin:(username:string,password:string)=>request<{authenticated:boolean;role:string;authMode:string}>('/api/auth/operator',{method:'POST',body:JSON.stringify({username,password})},'MUNICIPAL_OPERATOR'),
  verifyOperatorToken:(token:string)=>request<{authenticated:boolean;role:string}>('/api/auth/operator',{method:'POST',headers:{Authorization:`Bearer ${token}`},body:'{}'},'MUNICIPAL_OPERATOR'),
  verifyDriverToken:(token:string)=>request('/api/reservations',{headers:{Authorization:`Bearer ${token}`}},'EV_DRIVER'),
  stations:(location?:{latitude:number;longitude:number},radiusKm=30)=>{const center=location||savedCoordinates();const params=new URLSearchParams();if(center){params.set('lat',String(center.latitude));params.set('lon',String(center.longitude));}if(center||radiusKm!==30)params.set('radiusKm',String(radiusKm));return request<Station[]>(`/api/stations${params.size?`?${params}`:''}`);},
  geocode:(query:string)=>request<{latitude:number;longitude:number;displayName:string;attribution:string}>(`/api/geocode?q=${encodeURIComponent(query)}`),
  route:(origin:{latitude:number;longitude:number},destination:{latitude:number;longitude:number})=>request<RouteSummary>(`/api/route?originLat=${origin.latitude}&originLon=${origin.longitude}&destinationLat=${destination.latitude}&destinationLon=${destination.longitude}`),
  updateStation:(id:string,changes:Partial<Station>)=>request<Station>(`/api/stations/${id}`,{method:'PATCH',body:JSON.stringify(changes)}),
  reservations:()=>request<Reservation[]>('/api/reservations'),
  reserve:(data:Pick<Reservation,'stationId'|'slot'|'energyKwh'|'targetSoc'|'budget'>&{currentSoc?:number;routeEnergyPercent?:number;emergencyReserveSoc?:number})=>request<Reservation>('/api/reservations',{method:'POST',body:JSON.stringify(data)}),
  cancelReservation:(id:string)=>request<Reservation>(`/api/reservations/${id}/cancel`,{method:'PATCH',body:'{}'}),
  payments:()=>request<Payment[]>('/api/payments'),
  createTestPayment:(amount:number)=>request<Payment>('/api/payments/test',{method:'POST',body:JSON.stringify({amount})}),
  submitPayment:(reservationId:string,utr:string)=>request<Payment>('/api/payments',{method:'POST',body:JSON.stringify({reservationId,utr})}),
  updatePayment:(id:string,status:'verified'|'rejected')=>request<Payment>(`/api/payments/${id}`,{method:'PATCH',body:JSON.stringify({status})}),
  disputes:()=>request<Dispute[]>('/api/disputes'),
  createDispute:(paymentId:string,reason:string,details:string)=>request<Dispute>('/api/disputes',{method:'POST',body:JSON.stringify({paymentId,reason,details})}),
  updateDispute:(id:string,status:string)=>request<Dispute>(`/api/disputes/${id}`,{method:'PATCH',body:JSON.stringify({status})}),
  chargingSessions:()=>request<ChargingSession[]>('/api/charging-sessions'),
  createChargingSession:(session:Pick<ChargingSession,'stationName'|'energyKwh'|'startedAt'|'endedAt'>&{stationId?:string|null})=>request<ChargingSession>('/api/charging-sessions',{method:'POST',body:JSON.stringify(session)}),
  reviewChargingSession:(id:string,reviewStatus:'verified'|'rejected')=>request<ChargingSession>(`/api/charging-sessions/${id}/review`,{method:'PATCH',body:JSON.stringify({reviewStatus})}),
  incidents:()=>request<Incident[]>('/api/incidents'),
  createIncident:(incident:Pick<Incident,'category'|'details'>&{stationId?:string|null;stationName?:string|null;paymentId?:string|null})=>request<Incident>('/api/incidents',{method:'POST',body:JSON.stringify(incident)}),
  updateIncident:(id:string,status:Incident['status'])=>request<Incident>(`/api/incidents/${id}`,{method:'PATCH',body:JSON.stringify({status})}),
  analytics:()=>{const center=savedCoordinates();const query=center?`?lat=${center.latitude}&lon=${center.longitude}`:'';return request<Analytics>(`/api/analytics${query}`);},
  audit:()=>request<Array<{id:string;action:string;entity:string;entityId:string;actor:string;createdAt:string}>>('/api/audit'),
  ask:(message:string,location?:{latitude:number;longitude:number})=>request<{reply:string;source:string}>('/api/assistant',{method:'POST',body:JSON.stringify({message,...location})}),
};
