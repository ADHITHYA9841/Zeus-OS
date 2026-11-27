import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
function loadLocalEnv() {
  const envPath = path.resolve(here, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    const raw = match[2].trim();
    const quoted = raw.match(/^(['"])(.*)\1$/);
    const value = quoted ? quoted[2] : raw.replace(/\s+#.*$/, '').trim();
    process.env[match[1]] = value;
  }
}
loadLocalEnv();
const port = Number(process.env.API_PORT || 3001);
const host = process.env.API_HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const storePath = process.env.ZEUS_DATA_FILE || path.join(here, 'data.json');
const distPath = path.resolve(here, '..', 'dist');
const sseClients = new Set();
const stationCache = new Map();
const geocodeCache = new Map();
const routeCache = new Map();
let ocpiCache = { at: 0, data: [] };
const cacheTtlMs = 5 * 60 * 1000;
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.WEB_ORIGIN || 'http://localhost:5173');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Zeus-Role, X-Zeus-User');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

let db;
try { db = JSON.parse(fs.readFileSync(storePath, 'utf8')); }
catch { db = { stations:[], reservations:[], payments:[], disputes:[], chargingSessions:[], incidents:[], audit:[] }; persist(); }
if (!Array.isArray(db.stations)) db.stations = [];
if (!Array.isArray(db.reservations)) db.reservations = [];
if (!Array.isArray(db.payments)) db.payments = [];
if (!Array.isArray(db.disputes)) db.disputes = [];
if (!Array.isArray(db.chargingSessions)) db.chargingSessions = [];
if (!Array.isArray(db.incidents)) db.incidents = [];
if (!Array.isArray(db.audit)) db.audit = [];
function broadcast(event,data={}) { const packet=`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for(const client of sseClients){try{client.write(packet);}catch{ sseClients.delete(client); }} }
function persist() { fs.mkdirSync(path.dirname(storePath), { recursive:true }); fs.writeFileSync(storePath, JSON.stringify(db, null, 2)); broadcast('database.changed',{updatedAt:new Date().toISOString()}); }
function audit(action, entity, id, actor='local-user') { db.audit.unshift({ id:crypto.randomUUID(), action, entity, entityId:id, actor, createdAt:new Date().toISOString() }); db.audit=db.audit.slice(0,500); }
function apiError(res, status, message) { return res.status(status).json({ error:message }); }
function hasOperatorAccess(req) {
  if (!['MUNICIPAL_OPERATOR','ADMIN'].includes(req.header('X-Zeus-Role'))) return false;
  if (process.env.NODE_ENV !== 'production') return true;
  const expected = process.env.ZEUS_OPERATOR_TOKEN || '';
  const supplied = (req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!expected || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && crypto.timingSafeEqual(expectedBytes, suppliedBytes);
}
function requireOperator(req,res,next) {
  if (process.env.NODE_ENV === 'production' && !process.env.ZEUS_OPERATOR_TOKEN) return apiError(res,503,'Operator access is not configured');
  if (!hasOperatorAccess(req)) return apiError(res,403,'Municipal operator role and valid operator token required');
  next();
}
function resolveDriverUserId(req) {
  if (process.env.NODE_ENV !== 'production') return req.header('X-Zeus-User') || 'local-user';
  let tokens = {};
  try { tokens = JSON.parse(process.env.ZEUS_DRIVER_TOKENS || '{}'); }
  catch { return null; }
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return null;
  const supplied = (req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied) return null;
  for (const [userId, token] of Object.entries(tokens)) {
    if (typeof token !== 'string' || !token) continue;
    const expectedBytes = Buffer.from(token);
    const suppliedBytes = Buffer.from(supplied);
    if (expectedBytes.length === suppliedBytes.length && crypto.timingSafeEqual(expectedBytes, suppliedBytes)) return userId;
  }
  return null;
}
function requireDriver(req,res,next) {
  if (process.env.NODE_ENV === 'production' && !process.env.ZEUS_DRIVER_TOKENS) return apiError(res,503,'Driver access is not configured');
  if (process.env.NODE_ENV === 'production' && req.header('X-Zeus-Role') !== 'EV_DRIVER') return apiError(res,403,'Driver role required');
  const userId = resolveDriverUserId(req);
  if (!userId) return apiError(res,401,'A valid driver access token is required');
  req.zeusUserId = userId;
  next();
}
function requestUserId(req) { return req.zeusUserId || req.header('X-Zeus-User') || 'local-user'; }
function hasOcpiConfig() { return Boolean(process.env.OCPI_API_URL && process.env.OCPI_TOKEN && process.env.OCPI_COUNTRY_CODE && process.env.OCPI_PARTY_ID); }
function configuredServiceArea() {
  const latitude = Number(process.env.ZEUS_DEFAULT_LAT);
  const longitude = Number(process.env.ZEUS_DEFAULT_LON);
  if (process.env.ZEUS_DEFAULT_LAT && process.env.ZEUS_DEFAULT_LON && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180) return { latitude, longitude };
  return null;
}
function stationProvider(latitude,longitude) { if(hasOcpiConfig())return 'ocpi-live';if(process.env.OCM_API_KEY)return 'open-charge-map-registry';if(Number.isFinite(latitude)&&Number.isFinite(longitude))return latitude>=15&&latitude<=75&&longitude>=-170&&longitude<=-50?'nlr-station-registry':'openstreetmap-station-registry';return 'location-based-station-registry'; }
function optionalNonNegativeNumber(name){if(!process.env[name]?.trim())return null;const value=Number(process.env[name]);return Number.isFinite(value)&&value>=0?value:null;}
function carbonFactors(){return{gridKgPerKwh:optionalNonNegativeNumber('ZEUS_GRID_CARBON_KG_PER_KWH'),evKmPerKwh:optionalNonNegativeNumber('ZEUS_EV_KM_PER_KWH'),combustionKgPerKm:optionalNonNegativeNumber('ZEUS_COMBUSTION_KG_PER_KM')};}
app.get('/api/health', (_req,res) => res.json({ status:'ok', mode:'local-api', persistence:'json-file', realtime:'server-sent-events', providers:{ stations:stationProvider(), liveAvailability:hasOcpiConfig(), geocoding:'openstreetmap-nominatim', gemini:Boolean(process.env.GEMINI_API_KEY) }, serviceAreaConfigured:Boolean(configuredServiceArea()) }));
app.get('/api/config',(_req,res)=>res.json({paymentVpa:process.env.UPI_VPA||null,testPaymentsEnabled:process.env.ZEUS_TEST_PAYMENTS==='true'&&process.env.NODE_ENV!=='production',carbonFactors:carbonFactors(),geminiConfigured:Boolean(process.env.GEMINI_API_KEY),tomtomConfigured:Boolean(process.env.TOMTOM_API_KEY),maptilerKey:process.env.MAPTILER_API_KEY||null,stationProvider:stationProvider(),availabilityFeedConfigured:hasOcpiConfig(),serviceAreaConfigured:Boolean(configuredServiceArea()),operatorAuthRequired:process.env.NODE_ENV==='production',operatorAccessConfigured:Boolean(process.env.ZEUS_OPERATOR_TOKEN),localOperatorCredentials:process.env.NODE_ENV==='production'?null:{username:process.env.ZEUS_LOCAL_OPERATOR_USERNAME||'operator@zeus.local',password:process.env.ZEUS_LOCAL_OPERATOR_PASSWORD||'ZeusLocal123!'}}));
app.post('/api/auth/operator',(req,res)=>{
  if(process.env.NODE_ENV==='production')return requireOperator(req,res,()=>res.json({authenticated:true,role:'MUNICIPAL_OPERATOR',authMode:'token'}));
  if(req.header('Authorization'))return requireOperator(req,res,()=>res.json({authenticated:true,role:'MUNICIPAL_OPERATOR',authMode:'token'}));
  const expectedUsername=process.env.ZEUS_LOCAL_OPERATOR_USERNAME||'operator@zeus.local';
  const expectedPassword=process.env.ZEUS_LOCAL_OPERATOR_PASSWORD||'ZeusLocal123!';
  const {username,password}=req.body||{};
  if(typeof username!=='string'||typeof password!=='string'||username.trim().toLowerCase()!==expectedUsername.toLowerCase()||password!==expectedPassword)return apiError(res,401,'Local operator credentials are incorrect');
  return res.json({authenticated:true,role:'MUNICIPAL_OPERATOR',authMode:'local'});
});
app.get('/api/events',(req,res)=>{res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();res.write(`event: connected\ndata: ${JSON.stringify({at:new Date().toISOString()})}\n\n`);sseClients.add(res);const heartbeat=setInterval(()=>res.write(': heartbeat\n\n'),25000);req.on('close',()=>{clearInterval(heartbeat);sseClients.delete(res);});});
function distanceKm(aLat,aLon,bLat,bLon){const r=6371;const dLat=(bLat-aLat)*Math.PI/180;const dLon=(bLon-aLon)*Math.PI/180;const a=Math.sin(dLat/2)**2+Math.cos(aLat*Math.PI/180)*Math.cos(bLat*Math.PI/180)*Math.sin(dLon/2)**2;return r*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));}
function mapOcmStation(poi){const info=poi.AddressInfo||{};const connections=poi.Connections||[];const powers=connections.map(c=>c.PowerKW).filter(Number.isFinite);const lines=[info.AddressLine1,info.Town,info.StateOrProvince,info.Country?.Title].filter(Boolean);return{id:`ocm-${poi.ID}`,name:info.Title||'Charging location',address:lines.join(', ')||'Address not provided',lat:info.Latitude,lon:info.Longitude,totalPorts:connections.length,connectorCountKnown:true,occupiedPorts:0,powerKw:powers.length?Math.max(...powers):0,pricePerKwh:0,gridStress:0,active:poi.StatusType?.IsOperational===true,queueMinutes:0,queueKnown:false,availabilityKnown:false,availabilityCountsKnown:false,canReserve:false,source:'Open Charge Map',dataProvider:poi.DataProvider?.Title||null,updatedAt:new Date().toISOString(),distanceKm:Number.isFinite(info.Distance)?info.Distance:null};}
function mapNlrStation(station,latitude,longitude){const totalPorts=['ev_level1_evse_num','ev_level2_evse_num','ev_dc_fast_num','ev_other_evse'].reduce((sum,key)=>sum+(Number(station[key])||0),0);const lat=Number(station.latitude),lon=Number(station.longitude);return{id:`nlr-${station.id}`,name:station.station_name||'EV charging station',address:[station.street_address,station.city,station.state,station.zip].filter(Boolean).join(', '),lat,lon,totalPorts,occupiedPorts:0,powerKw:0,pricePerKwh:0,gridStress:0,active:station.status_code==='E',queueMinutes:0,queueKnown:false,availabilityKnown:false,availabilityCountsKnown:false,canReserve:false,source:'NLR station registry',dataProvider:station.ev_network||'U.S. Department of Energy AFDC',updatedAt:station.updated_at||station.date_last_confirmed||null,distanceKm:Number.isFinite(lat)&&Number.isFinite(lon)?Number(distanceKm(latitude,longitude,lat,lon).toFixed(1)):null,connectorTypes:station.ev_connector_types||[],connectorCountKnown:['ev_level1_evse_num','ev_level2_evse_num','ev_dc_fast_num','ev_other_evse'].some(key=>station[key]!==null&&station[key]!==undefined)};}
function overpassEndpoint(latitude,longitude){if(process.env.OVERPASS_API_URL)return process.env.OVERPASS_API_URL;if(longitude>=60)return 'https://ovp.dresel.systems/api-as/interpreter';if(longitude<=-30)return latitude<15?'https://ovp.dresel.systems/api-sa/interpreter':'https://ovp.dresel.systems/api-na/interpreter';return 'https://ovp.dresel.systems/api/interpreter';}
function mapOsmStation(element,latitude,longitude,updatedAt){const tags=element.tags||{};const lat=Number(element.lat??element.center?.lat),lon=Number(element.lon??element.center?.lon);const socketCounts=Object.entries(tags).filter(([key])=>key.startsWith('socket:')&&!key.endsWith(':output')).map(([,value])=>Number(value)).filter(Number.isFinite);const capacity=Number(tags.capacity);const totalPorts=Number.isFinite(capacity)&&capacity>0?capacity:socketCounts.reduce((sum,count)=>sum+count,0);const outputs=Object.entries(tags).filter(([key])=>key.startsWith('socket:')&&key.endsWith(':output')).map(([,value])=>String(value));const powerSource=tags['charging_station:output']||tags.output||outputs[0]||'';const powerMatch=String(powerSource).match(/([\d.]+)\s*(kW|MW|W)?/i);const powerValue=powerMatch?Number(powerMatch[1]):0;const powerKw=powerMatch?Number((powerValue*(powerMatch[2]?.toUpperCase()==='MW'?1000:powerMatch[2]?.toUpperCase()==='W'?0.001:1)).toFixed(1)):0;return{id:`osm-${element.type}-${element.id}`,name:tags.name||tags.operator||'EV charging station',address:[tags['addr:street'],tags['addr:housenumber'],tags['addr:city']||tags['addr:town']||tags['addr:suburb'],tags['addr:postcode']].filter(Boolean).join(', ')||'Address not provided',lat,lon,totalPorts,occupiedPorts:0,powerKw,pricePerKwh:0,gridStress:0,active:true,queueMinutes:0,queueKnown:false,availabilityKnown:false,availabilityCountsKnown:false,canReserve:false,source:'OpenStreetMap station registry',dataProvider:tags.operator||'OpenStreetMap contributors',updatedAt,distanceKm:Number.isFinite(lat)&&Number.isFinite(lon)?Number(distanceKm(latitude,longitude,lat,lon).toFixed(1)):null,connectorTypes:Object.keys(tags).filter(key=>key.startsWith('socket:')&&!key.endsWith(':output')).map(key=>key.slice(7)),connectorCountKnown:(Number.isFinite(capacity)&&capacity>0)||socketCounts.length>0};}
async function fetchOsmNearby(latitude,longitude,radiusKm){const radiusMeters=Math.round(radiusKm*1000);const query=`[out:json][timeout:20];(node(around:${radiusMeters},${latitude},${longitude})[amenity=charging_station];way(around:${radiusMeters},${latitude},${longitude})[amenity=charging_station];);out center tags;`;const response=await fetch(overpassEndpoint(latitude,longitude),{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8','Accept':'application/json','User-Agent':'ZEUS-OS/1.0 charging-station-discovery'},body:query,signal:AbortSignal.timeout(25_000)});if(!response.ok)throw new Error(`OpenStreetMap station registry returned HTTP ${response.status}`);const payload=await response.json();if(!Array.isArray(payload.elements))throw new Error('OpenStreetMap station registry returned an invalid result');const updatedAt=payload.osm3s?.timestamp_osm_base||null;return payload.elements.filter(element=>Number.isFinite(Number(element.lat??element.center?.lat))&&Number.isFinite(Number(element.lon??element.center?.lon))).map(element=>mapOsmStation(element,latitude,longitude,updatedAt)).sort((a,b)=>a.distanceKm-b.distanceKm);}
function mapOcpiLocation(location,latitude,longitude){
  const coordinates=location.coordinates||{};const lat=Number(coordinates.latitude),lon=Number(coordinates.longitude);
  const allEvses=Array.isArray(location.evses)?location.evses:[];
  const evses=allEvses.filter(evse=>!['REMOVED','PLANNED'].includes(String(evse.status||'').toUpperCase()));
  const knownStatuses=new Set(['AVAILABLE','BLOCKED','CHARGING','INOPERATIVE','OUTOFORDER','RESERVED']);
  const statuses=evses.map(evse=>String(evse.status||'UNKNOWN').toUpperCase());
  const availabilityCounts={available:0,occupied:0,offline:0,faulty:0,blocked:0};
  for(const status of statuses){if(status==='AVAILABLE')availabilityCounts.available++;else if(status==='CHARGING'||status==='RESERVED')availabilityCounts.occupied++;else if(status==='INOPERATIVE')availabilityCounts.offline++;else if(status==='OUTOFORDER')availabilityCounts.faulty++;else if(status==='BLOCKED')availabilityCounts.blocked++;}
  const locationStatus=String(location.status||'').toUpperCase();
  if(location.publish===false||locationStatus==='INOPERATIVE'){
    availabilityCounts.offline=evses.length;availabilityCounts.available=0;availabilityCounts.occupied=0;availabilityCounts.faulty=0;availabilityCounts.blocked=0;
  }
  const availabilityCountsKnown=statuses.length>0&&statuses.every(status=>knownStatuses.has(status));
  const powers=evses.flatMap(evse=>Array.isArray(evse.connectors)?evse.connectors:[]).map(connector=>Number(connector.max_electric_power)).filter(Number.isFinite);
  const provider=process.env.OCPI_PROVIDER_NAME||`${location.party_id||'Charging network'} (OCPI)`;
  return{id:`ocpi-${location.country_code||''}-${location.party_id||''}-${location.id}`,name:location.name||location.id||'Charging location',address:[location.address,location.city,location.postal_code,location.country].filter(Boolean).join(', '),lat,lon,totalPorts:evses.length,connectorCountKnown:true,occupiedPorts:Math.max(0,evses.length-availabilityCounts.available),availabilityCounts,availabilityCountsKnown,powerKw:powers.length?Math.max(...powers)/1000:0,pricePerKwh:0,gridStress:0,queueMinutes:0,queueKnown:false,availabilityKnown:availabilityCountsKnown,canReserve:false,source:'OCPI live status',dataProvider:provider,updatedAt:location.last_updated||null,distanceKm:Number.isFinite(lat)&&Number.isFinite(lon)&&Number.isFinite(latitude)&&Number.isFinite(longitude)?Number(distanceKm(latitude,longitude,lat,lon).toFixed(1)):null};
}function nextOcpiPage(linkHeader){const next=linkHeader?.split(',').map(part=>part.match(/<([^>]+)>\s*;\s*rel="?next"?/i)).find(Boolean);return next?.[1]||null;}
async function fetchOcpiLocations(){if(!hasOcpiConfig())throw new Error('OCPI location feed is not fully configured');if(Date.now()-ocpiCache.at<60_000)return ocpiCache.data;const locations=[];let nextUrl=process.env.OCPI_API_URL;let page=0;while(nextUrl&&page<20){const response=await fetch(nextUrl,{headers:{Authorization:`Token ${process.env.OCPI_TOKEN}`,'Accept':'application/json','X-Request-ID':crypto.randomUUID(),'X-Correlation-ID':crypto.randomUUID(),'X-Client-Country-Code':process.env.OCPI_COUNTRY_CODE,'X-Client-Party-Id':process.env.OCPI_PARTY_ID},signal:AbortSignal.timeout(15_000)});if(!response.ok)throw new Error(`OCPI provider returned HTTP ${response.status}`);const envelope=await response.json();if(envelope.status_code!==undefined&&envelope.status_code!==1000)throw new Error(`OCPI provider returned status ${envelope.status_code}`);if(!Array.isArray(envelope.data))throw new Error('OCPI provider returned no location list');locations.push(...envelope.data);const link=nextOcpiPage(response.headers.get('link'));nextUrl=link?new URL(link,nextUrl).toString():null;page++;}if(nextUrl)throw new Error('OCPI location feed exceeded the 20-page safety limit');ocpiCache={at:Date.now(),data:locations};broadcast('stations.updated',{source:'OCPI',updatedAt:new Date().toISOString()});return locations;}
async function getNearbyStations(latitude,longitude,radiusKm){const key=`${latitude.toFixed(3)}:${longitude.toFixed(3)}:${radiusKm}`;const cached=stationCache.get(key);const cacheAge=cached?.data?.[0]?.source==='OpenStreetMap station registry'?30*60_000:hasOcpiConfig()?60_000:process.env.OCM_API_KEY?cacheTtlMs:10*60_000;if(cached&&Date.now()-cached.at<cacheAge)return cached.data;if(hasOcpiConfig()){const data=(await fetchOcpiLocations()).map(location=>mapOcpiLocation(location,latitude,longitude)).filter(station=>Number.isFinite(station.lat)&&Number.isFinite(station.lon)&&station.distanceKm<=radiusKm).sort((a,b)=>a.distanceKm-b.distanceKm);stationCache.set(key,{at:Date.now(),data});return data;}if(process.env.OCM_API_KEY){const url=new URL('https://api.openchargemap.io/v3/poi/');for(const [name,value] of Object.entries({output:'json',latitude:String(latitude),longitude:String(longitude),distance:String(radiusKm),distanceunit:'KM',maxresults:'50',compact:'true',verbose:'false',client:'zeus-os-web'}))url.searchParams.set(name,value);const response=await fetch(url,{headers:{'X-API-Key':process.env.OCM_API_KEY,'User-Agent':'ZEUS-OS-Web/1.0 (station discovery)'},signal:AbortSignal.timeout(15_000)});if(!response.ok)throw new Error(`Open Charge Map returned ${response.status}`);const payload=await response.json();if(!Array.isArray(payload))throw new Error('Open Charge Map returned an invalid station list');const data=payload.filter(p=>Number.isFinite(p.AddressInfo?.Latitude)&&Number.isFinite(p.AddressInfo?.Longitude)).map(mapOcmStation);stationCache.set(key,{at:Date.now(),data});broadcast('stations.updated',{source:'Open Charge Map',updatedAt:new Date().toISOString()});return data;}let data=[];const inNlrCoverage=latitude>=15&&latitude<=75&&longitude>=-170&&longitude<=-50;if(inNlrCoverage&&process.env.NLR_API_KEY){const url=new URL('https://developer.nlr.gov/api/alt-fuel-stations/v1/nearest.json');for(const [name,value] of Object.entries({api_key:process.env.NLR_API_KEY,latitude:String(latitude),longitude:String(longitude),radius:String(Math.min(500,radiusKm/1.609344)),fuel_type:'ELEC',access:'public',limit:'200'}))url.searchParams.set(name,value);const response=await fetch(url,{headers:{'Accept':'application/json','User-Agent':'ZEUS-OS/1.0 EV station discovery'},signal:AbortSignal.timeout(15_000)});if(!response.ok)throw new Error(`NLR station registry returned HTTP ${response.status}`);const payload=await response.json();if(!Array.isArray(payload.fuel_stations))throw new Error('NLR station registry returned an invalid station list');data=payload.fuel_stations.filter(s=>Number.isFinite(Number(s.latitude))&&Number.isFinite(Number(s.longitude))).map(s=>mapNlrStation(s,latitude,longitude)).filter(s=>s.distanceKm<=radiusKm).sort((a,b)=>a.distanceKm-b.distanceKm);}if(!data.length)data=await fetchOsmNearby(latitude,longitude,radiusKm);stationCache.set(key,{at:Date.now(),data});broadcast('stations.updated',{source:data[0]?.source||'station registry',updatedAt:new Date().toISOString()});return data;}
async function geocodePlace(query){const key=query.trim().toLowerCase();const cached=geocodeCache.get(key);if(cached&&Date.now()-cached.at<24*60*60*1000)return cached.data;const wait=Math.max(0,1100-(Date.now()-lastGeocodeAt));if(wait)await new Promise(resolve=>setTimeout(resolve,wait));lastGeocodeAt=Date.now();const url=new URL('https://nominatim.openstreetmap.org/search');url.searchParams.set('q',query);url.searchParams.set('format','jsonv2');url.searchParams.set('limit','1');const response=await fetch(url,{headers:{'User-Agent':`ZEUS-OS-Web/1.0 (${process.env.ZEUS_CONTACT_EMAIL||'charging-station-discovery'})`,'Accept-Language':'en'},signal:AbortSignal.timeout(10_000)});if(!response.ok)throw new Error(`Geocoding returned ${response.status}`);const results=await response.json();if(!results.length)throw new Error('No matching location found. Try a nearby city or address.');const data={latitude:Number(results[0].lat),longitude:Number(results[0].lon),displayName:results[0].display_name,attribution:'© OpenStreetMap contributors'};geocodeCache.set(key,{at:Date.now(),data});return data;}
let lastGeocodeAt=0;
app.get('/api/geocode',async(req,res)=>{const query=typeof req.query.q==='string'?req.query.q.trim():'';if(query.length<3||query.length>160)return apiError(res,400,'Enter a location between 3 and 160 characters');try{return res.json(await geocodePlace(query));}catch(error){console.error('Geocoding failed:',error.message);return apiError(res,502,error.message||'Geocoding service is unavailable');}});
app.get('/api/route',async(req,res)=>{
  if(!process.env.TOMTOM_API_KEY)return apiError(res,503,'Traffic routing is not configured. Set TOMTOM_API_KEY on the server.');
  const values=['originLat','originLon','destinationLat','destinationLon'].map(key=>Number(req.query[key]));
  const [originLat,originLon,destinationLat,destinationLon]=values;
  if(!values.every(Number.isFinite)||originLat< -90||originLat>90||destinationLat< -90||destinationLat>90||originLon< -180||originLon>180||destinationLon< -180||destinationLon>180)
    return apiError(res,400,'Provide valid origin and destination coordinates');
  const key=values.map(value=>value.toFixed(4)).join(':');
  const cached=routeCache.get(key);
  if(cached&&Date.now()-cached.at<120_000)return res.json(cached.data);
  try{
    const url=new URL(`https://api.tomtom.com/routing/1/calculateRoute/${originLat},${originLon}:${destinationLat},${destinationLon}/json`);
    url.searchParams.set('key',process.env.TOMTOM_API_KEY);
    url.searchParams.set('traffic','true');
    url.searchParams.set('computeTravelTimeFor','all');
    url.searchParams.set('routeType','fastest');
    url.searchParams.set('sectionType','traffic');
    url.searchParams.set('travelMode','car');
    const response=await fetch(url,{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(15_000)});
    if(!response.ok)throw new Error(`TomTom Routing API returned HTTP ${response.status}`);
    const payload=await response.json();
    const summary=payload.routes?.[0]?.summary;
    if(!summary||!Number.isFinite(summary.travelTimeInSeconds)||!Number.isFinite(summary.lengthInMeters))throw new Error('TomTom returned no usable route');
    const result={distanceKm:Number((summary.lengthInMeters/1000).toFixed(1)),travelMinutes:Number((summary.travelTimeInSeconds/60).toFixed(1)),trafficDelayMinutes:Number(((summary.trafficDelayInSeconds||0)/60).toFixed(1)),freeFlowMinutes:Number.isFinite(summary.noTrafficTravelTimeInSeconds)?Number((summary.noTrafficTravelTimeInSeconds/60).toFixed(1)):null,source:'TomTom Routing API',updatedAt:new Date().toISOString()};
    routeCache.set(key,{at:Date.now(),data:result});
    return res.json(result);
  }catch(error){console.error('Traffic route failed:',error.message);return apiError(res,502,error.message||'Traffic routing is unavailable.');}
});
app.get('/api/stations',async(req,res)=>{
  const hasLocation=req.query.lat!==undefined||req.query.lon!==undefined;
  const defaultCenter=configuredServiceArea();
  if (!hasLocation && !defaultCenter) return apiError(res,400,'Choose a location or configure ZEUS_DEFAULT_LAT and ZEUS_DEFAULT_LON before searching stations');
  const latitude=hasLocation?Number(req.query.lat):defaultCenter.latitude;
  const longitude=hasLocation?Number(req.query.lon):defaultCenter.longitude;
  const radiusKm=Number(req.query.radiusKm||30);
  if(!Number.isFinite(latitude)||latitude< -90||latitude>90||!Number.isFinite(longitude)||longitude< -180||longitude>180||!Number.isFinite(radiusKm)||radiusKm<1||radiusKm>100)
    return apiError(res,400,'A valid location and radius between 1 and 100 km are required');
  try{const stations=await getNearbyStations(latitude,longitude,radiusKm);return res.json(stations.map(station=>({...station,inboundReservations:db.reservations.filter(reservation=>reservation.stationId===station.id&&reservation.status==='confirmed').length,inboundReservationsKnown:true,gridStressKnown:false})));}
  catch(error){console.error('Station provider failed:',error.message);return apiError(res,502,error.message||'Station registry is unavailable right now.');}
});
app.get('/api/stations/:id',(req,res)=>apiError(res,404,'Individual station details are not available from the connected registry'));
app.patch('/api/stations/:id',requireOperator,(_req,res)=>apiError(res,503,'Station control requires an authenticated operator control integration'));
app.get('/api/reservations', requireDriver, (req,res) => res.json(db.reservations.filter(r=>r.userId===requestUserId(req))));
app.post('/api/reservations',requireDriver,(_req,res)=>apiError(res,503,'Reservations require an authenticated operator booking integration'));
app.patch('/api/reservations/:id/cancel',requireDriver,(req,res)=>{const r=db.reservations.find(x=>x.id===req.params.id);if(!r)return apiError(res,404,'Reservation not found');if(r.userId!==requestUserId(req))return apiError(res,403,'Reservation belongs to another user');if(r.status!=='confirmed')return apiError(res,409,'Reservation cannot be cancelled');r.status='cancelled';audit('reservation.cancelled','reservation',r.id,r.userId);persist();res.json(r);});
app.get('/api/payments',(req,res)=>{if(['MUNICIPAL_OPERATOR','ADMIN'].includes(req.header('X-Zeus-Role')))return requireOperator(req,res,()=>res.json(db.payments));return requireDriver(req,res,()=>res.json(db.payments.filter(p=>p.userId===requestUserId(req))));});
app.post('/api/payments',requireDriver,(req,res)=>{if(!process.env.UPI_VPA)return apiError(res,503,'UPI payments are not configured. Set UPI_VPA on the server before accepting payment references.');const {reservationId,utr}=req.body||{};const userId=requestUserId(req);const r=db.reservations.find(x=>x.id===reservationId&&x.userId===userId);if(!r)return apiError(res,404,'Reservation not found');if(r.status!=='confirmed')return apiError(res,409,'Payment can only be submitted for a confirmed reservation');if(db.payments.some(p=>p.reservationId===reservationId&&p.userId===userId))return apiError(res,409,'A payment has already been submitted for this reservation');if(typeof utr!=='string'||!/^\d{12}$/.test(utr))return apiError(res,400,'Enter a 12-digit UPI UTR');if(db.payments.some(p=>p.utr===utr))return apiError(res,409,'This UTR has already been submitted');const payment={id:crypto.randomUUID(),reservationId,amount:r.cost,utr,status:'submitted_for_review',userId,createdAt:new Date().toISOString()};db.payments.unshift(payment);audit('payment.submitted','payment',payment.id,payment.userId);persist();res.status(201).json(payment);});
app.post('/api/payments/test',requireDriver,(req,res)=>{if(process.env.NODE_ENV==='production'||process.env.ZEUS_TEST_PAYMENTS!=='true')return apiError(res,404,'Test payments are disabled outside local development');const amount=Number(req.body?.amount);if(!Number.isFinite(amount)||amount<=0||amount>100000)return apiError(res,400,'Enter a test amount between 0.01 and 100,000');const userId=requestUserId(req);const payment={id:crypto.randomUUID(),reservationId:'test-checkout',amount:Number(amount.toFixed(2)),utr:`TEST-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,status:'submitted_for_review',userId,createdAt:new Date().toISOString(),testPayment:true,paymentMethod:'test_qr'};db.payments.unshift(payment);audit('payment.test_created','payment',payment.id,payment.userId);persist();res.status(201).json(payment);});app.patch('/api/payments/:id',requireOperator,(req,res)=>{const payment=db.payments.find(item=>item.id===req.params.id);if(!payment)return apiError(res,404,'Payment not found');const {status}=req.body||{};if(!['verified','rejected'].includes(status))return apiError(res,400,'Payment status must be verified or rejected');if(payment.status!=='submitted_for_review'&&payment.status!==status)return apiError(res,409,'A reviewed payment cannot be changed to a different outcome');payment.status=status;payment.reviewedAt=new Date().toISOString();payment.reviewedBy=req.header('X-Zeus-User')||'municipal-operator';audit('payment.reviewed','payment',payment.id,payment.reviewedBy);persist();res.json(payment);});
function disputeView(dispute){const payment=db.payments.find(item=>item.id===dispute.paymentId);return{...dispute,paymentReference:payment?.utr||null,paymentAmount:payment?.amount??null,paymentStatus:payment?.status||null,reservationId:payment?.reservationId||null};}
app.get('/api/disputes',(req,res)=>{const isOperator=['MUNICIPAL_OPERATOR','ADMIN'].includes(req.header('X-Zeus-Role'));const send=()=>res.json((isOperator?db.disputes:db.disputes.filter(dispute=>dispute.userId===requestUserId(req))).map(disputeView));if(isOperator)return requireOperator(req,res,send);return requireDriver(req,res,send);});
app.post('/api/disputes',requireDriver,(req,res)=>{const {paymentId,reason,details}=req.body||{};const userId=requestUserId(req);if(typeof paymentId!=='string'||!paymentId.trim())return apiError(res,400,'Select a payment to dispute');const payment=db.payments.find(item=>item.id===paymentId&&item.userId===userId);if(!payment)return apiError(res,404,'This payment is not available for the signed-in driver');if(payment.status==='rejected')return apiError(res,409,'A rejected payment cannot be disputed');if(db.disputes.some(item=>item.paymentId===paymentId&&['open','in_review'].includes(item.status)))return apiError(res,409,'An active dispute already exists for this payment');const allowedReasons=['Payment not reflected','Incorrect amount charged','Duplicate transaction','Locked charging bay','Other'];if(typeof reason!=='string'||!allowedReasons.includes(reason))return apiError(res,400,'Choose a valid dispute reason');if(typeof details!=='string'||details.trim().length<10||details.trim().length>2000)return apiError(res,400,'Describe the issue in 10 to 2,000 characters');const dispute={id:crypto.randomUUID(),paymentId,reason,details:details.trim(),status:'open',userId,createdAt:new Date().toISOString()};db.disputes.unshift(dispute);audit('dispute.created','dispute',dispute.id,userId);persist();res.status(201).json(disputeView(dispute));});
app.patch('/api/disputes/:id',requireOperator,(req,res)=>{const dispute=db.disputes.find(item=>item.id===req.params.id);if(!dispute)return apiError(res,404,'Dispute not found');if(!['open','in_review','resolved','rejected'].includes(req.body?.status))return apiError(res,400,'Choose open, in review, resolved, or rejected');if(['resolved','rejected'].includes(dispute.status)&&req.body.status!==dispute.status)return apiError(res,409,'A closed dispute cannot be reopened or changed');dispute.status=req.body.status;dispute.updatedAt=new Date().toISOString();dispute.updatedBy=req.header('X-Zeus-User')||'municipal-operator';audit('dispute.status_changed','dispute',dispute.id,dispute.updatedBy);persist();res.json(disputeView(dispute));});
app.get('/api/charging-sessions',(req,res)=>{if(['MUNICIPAL_OPERATOR','ADMIN'].includes(req.header('X-Zeus-Role')))return requireOperator(req,res,()=>res.json(db.chargingSessions));return requireDriver(req,res,()=>res.json(db.chargingSessions.filter(session=>session.userId===requestUserId(req))));});
app.post('/api/charging-sessions',requireDriver,(req,res)=>{const {stationId,stationName,energyKwh,startedAt,endedAt}=req.body||{};const userId=requestUserId(req);const energy=Number(energyKwh);const start=Date.parse(startedAt);const end=Date.parse(endedAt);if(typeof stationName!=='string'||!stationName.trim()||stationName.trim().length>180)return apiError(res,400,'Provide a station name up to 180 characters');if(!Number.isFinite(energy)||energy<=0||energy>500)return apiError(res,400,'Energy must be between 0.01 and 500 kWh');if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end>Date.now()+5*60_000||end-start>24*60*60_000)return apiError(res,400,'Provide a valid charging start and end time within a 24-hour session');const session={id:crypto.randomUUID(),userId,stationId:typeof stationId==='string'&&stationId.trim()?stationId.trim().slice(0,180):null,stationName:stationName.trim(),energyKwh:Number(energy.toFixed(3)),startedAt:new Date(start).toISOString(),endedAt:new Date(end).toISOString(),source:'driver_reported',reviewStatus:'reported',createdAt:new Date().toISOString()};db.chargingSessions.unshift(session);audit('charging_session.reported','charging_session',session.id,userId);persist();res.status(201).json(session);});
app.patch('/api/charging-sessions/:id/review',requireOperator,(req,res)=>{const session=db.chargingSessions.find(item=>item.id===req.params.id);if(!session)return apiError(res,404,'Charging session not found');const {reviewStatus}=req.body||{};if(!['verified','rejected'].includes(reviewStatus))return apiError(res,400,'Review status must be verified or rejected');session.reviewStatus=reviewStatus;session.reviewedAt=new Date().toISOString();session.reviewedBy=req.header('X-Zeus-User')||'municipal-operator';audit('charging_session.reviewed','charging_session',session.id,session.reviewedBy);persist();res.json(session);});
app.get('/api/incidents',(req,res)=>{if(['MUNICIPAL_OPERATOR','ADMIN'].includes(req.header('X-Zeus-Role')))return requireOperator(req,res,()=>res.json(db.incidents));return requireDriver(req,res,()=>res.json(db.incidents.filter(incident=>incident.userId===requestUserId(req))));});
app.post('/api/incidents',requireDriver,(req,res)=>{const {category,stationId,stationName,paymentId,details}=req.body||{};const userId=requestUserId(req);if(!['charger_fault','payment_issue','other'].includes(category))return apiError(res,400,'Choose a charger fault, payment issue, or other report category');if(typeof details!=='string'||details.trim().length<10||details.trim().length>3000)return apiError(res,400,'Describe the issue in 10 to 3,000 characters');if(stationName!==undefined&&(typeof stationName!=='string'||stationName.trim().length>180))return apiError(res,400,'Station name must be under 180 characters');if(paymentId){const payment=db.payments.find(item=>item.id===paymentId&&item.userId===userId);if(!payment)return apiError(res,404,'Payment record not found for this driver');}const priority=category==='charger_fault'&&/(smoke|fire|spark|electric shock|injury)/i.test(details)?'urgent':category==='charger_fault'?'high':category==='payment_issue'?'normal':'normal';const incident={id:crypto.randomUUID(),userId,category,stationId:typeof stationId==='string'&&stationId.trim()?stationId.trim().slice(0,180):null,stationName:stationName?.trim()||null,paymentId:paymentId||null,details:details.trim(),priority,status:'open',createdAt:new Date().toISOString()};db.incidents.unshift(incident);audit('incident.created','incident',incident.id,userId);persist();res.status(201).json(incident);});
app.patch('/api/incidents/:id',requireOperator,(req,res)=>{const incident=db.incidents.find(item=>item.id===req.params.id);if(!incident)return apiError(res,404,'Incident not found');const {status}=req.body||{};if(!['open','in_review','resolved','rejected'].includes(status))return apiError(res,400,'Incident status is invalid');incident.status=status;incident.updatedAt=new Date().toISOString();incident.updatedBy=req.header('X-Zeus-User')||'municipal-operator';audit('incident.status_changed','incident',incident.id,incident.updatedBy);persist();res.json(incident);});
app.get('/api/analytics',(req,res)=>{
  const operator=['MUNICIPAL_OPERATOR','ADMIN'].includes(req.header('X-Zeus-Role'));
  const build=async()=>{
    const userId=operator?null:requestUserId(req);
    const owns=record=>operator||record.userId===userId;
    const reservations=db.reservations.filter(owns),payments=db.payments.filter(owns),disputes=db.disputes.filter(owns),incidents=db.incidents.filter(owns),sessions=db.chargingSessions.filter(owns);
    const hasCoordinates=req.query.lat!==undefined||req.query.lon!==undefined;const defaultCenter=configuredServiceArea();
    const hasCenter=hasCoordinates||Boolean(defaultCenter);
    const latitude=hasCoordinates?Number(req.query.lat):defaultCenter?.latitude;const longitude=hasCoordinates?Number(req.query.lon):defaultCenter?.longitude;
    if(hasCoordinates&&(!Number.isFinite(latitude)||latitude< -90||latitude>90||!Number.isFinite(longitude)||longitude< -180||longitude>180))return apiError(res,400,'Provide valid latitude and longitude values');
    let stations=[],stationProviderError=null;
    if(hasCenter){try{stations=await getNearbyStations(latitude,longitude,100);}catch(error){stationProviderError=error.message||'Configured station provider is unavailable.';}}
    const reporting=stations.filter(station=>station.availabilityCountsKnown&&station.availabilityCounts);const availabilityCounts=reporting.length?reporting.reduce((sum,station)=>({available:sum.available+station.availabilityCounts.available,occupied:sum.occupied+station.availabilityCounts.occupied,offline:sum.offline+station.availabilityCounts.offline,faulty:sum.faulty+station.availabilityCounts.faulty,blocked:sum.blocked+station.availabilityCounts.blocked}),{available:0,occupied:0,offline:0,faulty:0,blocked:0}):null;
    const live=hasOcpiConfig();const ports=stations.reduce((sum,station)=>sum+station.totalPorts,0);const occupied=stations.reduce((sum,station)=>sum+station.occupiedPorts,0);const queues=stations.filter(station=>station.queueKnown===true);const gridTelemetry=stations.filter(station=>station.gridStressKnown===true);const acceptedSessions=sessions.filter(session=>session.reviewStatus!=='rejected');const energyKwh=Number(acceptedSessions.reduce((sum,session)=>sum+Number(session.energyKwh||0),0).toFixed(3));const verifiedKwh=sessions.filter(session=>session.reviewStatus==='verified').reduce((sum,session)=>sum+Number(session.energyKwh||0),0);const factors=carbonFactors();const carbonSavingsKg=factors.gridKgPerKwh!==null&&factors.evKmPerKwh!==null&&factors.combustionKgPerKm!==null?Number((verifiedKwh*factors.evKmPerKwh*factors.combustionKgPerKm-verifiedKwh*factors.gridKgPerKwh).toFixed(3)):null;
    return res.json({stationCount:hasCenter?stations.length:null,activeStations:hasCenter?stations.filter(station=>station.active).length:null,totalPorts:hasCenter?ports:null,activePorts:live?occupied:null,utilization:live?(ports?Number((occupied/ports*100).toFixed(1)):0):null,activeReservations:reservations.filter(reservation=>reservation.status==='confirmed').length,queueAverage:queues.length?Number((queues.reduce((sum,station)=>sum+station.queueMinutes,0)/queues.length).toFixed(1)):null,gridAlerts:gridTelemetry.length?gridTelemetry.filter(station=>station.gridStress>=0.65).length:null,disputesOpen:disputes.filter(dispute=>['open','in_review'].includes(dispute.status)).length,incidentsOpen:incidents.filter(incident=>['open','in_review'].includes(incident.status)).length,paymentRecords:payments.length,paymentsPending:payments.filter(payment=>payment.status==='submitted_for_review').length,chargingSessions:sessions.length,energyKwh,carbonSavingsKg,availabilityCounts,providerConfigured:hasCenter,availabilityFeedConfigured:live,stationProvider:stationProvider(latitude,longitude),searchCenter:hasCenter?{latitude,longitude}:null,stationProviderError});
  };
  if(operator)return requireOperator(req,res,()=>void build());
  return requireDriver(req,res,()=>void build());
});app.get('/api/audit',requireOperator,(req,res)=>res.json(db.audit));
app.post('/api/assistant',async(req,res)=>{
  const {message}=req.body;if(typeof message!=='string'||!message.trim()||message.length>2000)return apiError(res,400,'Enter a message up to 2,000 characters');
  const hasCoordinates=req.body.latitude!==undefined||req.body.longitude!==undefined;const defaultCenter=configuredServiceArea();if(!hasCoordinates&&!defaultCenter)return apiError(res,400,'Choose a location before asking about nearby charging stations');
  const latitude=hasCoordinates?Number(req.body.latitude):defaultCenter.latitude;const longitude=hasCoordinates?Number(req.body.longitude):defaultCenter.longitude;if(!Number.isFinite(latitude)||latitude< -90||latitude>90||!Number.isFinite(longitude)||longitude< -180||longitude>180)return apiError(res,400,'A valid latitude and longitude are required');
  let stations=[];try{stations=await getNearbyStations(latitude,longitude,30);}catch(error){return apiError(res,502,error.message||'Nearby station data is unavailable.');}
  const source=stations[0]?.source||stationProvider(latitude,longitude);const liveAvailability=stations.some(station=>station.availabilityKnown===true);
  if(process.env.GEMINI_API_KEY){try{const prompt={stationSource:source,liveAvailabilityReported:liveAvailability,stations:stations.slice(0,30),driverRequest:message};const response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':process.env.GEMINI_API_KEY},body:JSON.stringify({systemInstruction:{parts:[{text:'You are ZEUS, an EV charging assistant. Use only the supplied station records. Never infer live connector availability, pricing, queues, battery state, vehicle range, or booking support when the data does not contain it. State clearly when data is registry-only. Do not claim to book or verify payments.'}]},contents:[{role:'user',parts:[{text:JSON.stringify(prompt)}]}]}),signal:AbortSignal.timeout(30_000)});if(!response.ok)throw new Error('Gemini service returned HTTP '+response.status);const payload=await response.json();const reply=payload.candidates?.[0]?.content?.parts?.map(part=>part.text||'').join('').trim();if(!reply)throw new Error('Gemini returned an empty response');return res.json({reply,source:'gemini-2.5-flash'});}catch(error){console.error('Gemini request failed:',error.message);return apiError(res,502,'AI service is unavailable. Please try again or use the station list.');}}
  if(!stations.length)return res.json({reply:'No charging station records were found within 30 km. Try another location or refresh the station list.',source});const available=stations.filter(station=>station.availabilityKnown===true&&station.active&&station.occupiedPorts<station.totalPorts);const availability=liveAvailability?available.length+' stations currently report available connectors.':'Live connector availability is not reported by '+source+'.';const nearby=stations.slice(0,5).map(station=>station.name+(station.distanceKm==null?'':' ('+station.distanceKm+' km)')).join(', ');res.json({reply:'Found '+stations.length+' station records nearby: '+nearby+'. '+availability,source:'live-station-data'});
});app.use('/api',(req,res)=>apiError(res,404,'API route not found'));
if(process.env.NODE_ENV==='production'){
  app.use(express.static(distPath,{index:false,etag:true,maxAge:'1d'}));
  app.get(/.*/,(req,res,next)=>{
    if(req.path.startsWith('/api/'))return next();
    res.setHeader('Cache-Control','no-cache');
    res.sendFile(path.join(distPath,'index.html'),error=>{if(error)next(error);});
  });
}
app.use((err,_req,res,_next)=>{
  console.error(err);
  if(res.headersSent)return;
  const status=Number.isInteger(err.status)&&err.status>=400&&err.status<500?err.status:500;
  const message=status===413?'Request body is too large':status===400?'Invalid JSON request body':'Internal server error';
  res.status(status).json({error:message});
});
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('API_PORT must be an integer between 1 and 65535');
app.listen(port,host,()=>console.log(`ZEUS API listening on http://${host}:${port}`));
