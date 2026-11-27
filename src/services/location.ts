import { useEffect, useState } from 'react';

export type DriverLocation={latitude:number;longitude:number;accuracy:number;capturedAt:string};
const STORAGE_KEY='zeus-driver-location';
export function getSavedLocation():DriverLocation|null{try{const parsed=JSON.parse(localStorage.getItem(STORAGE_KEY)||'null') as DriverLocation|null;if(parsed&&Number.isFinite(parsed.latitude)&&Number.isFinite(parsed.longitude))return parsed;}catch{/* ignore stale browser storage */}return null;}
export function storeCoordinates(latitude:number,longitude:number,accuracy=0):DriverLocation{const location={latitude,longitude,accuracy,capturedAt:new Date().toISOString()};localStorage.setItem(STORAGE_KEY,JSON.stringify(location));return location;}
export function saveLocation(position:GeolocationPosition):DriverLocation{return storeCoordinates(position.coords.latitude,position.coords.longitude,position.coords.accuracy);}
let pendingLocationRequest:Promise<DriverLocation>|null=null;
export function requestDriverLocation():Promise<DriverLocation>{
  if(pendingLocationRequest)return pendingLocationRequest;
  const request=new Promise<DriverLocation>((resolve,reject)=>{
    if(!navigator.geolocation){reject(new Error('This browser does not support location access.'));return;}
    navigator.geolocation.getCurrentPosition(position=>resolve(saveLocation(position)),error=>{
      const message=error.code===error.PERMISSION_DENIED?'Location permission was denied. You can enable it in browser site settings.':error.code===error.TIMEOUT?'Location lookup timed out. Try again.':'Location is unavailable. Check device location settings.';
      reject(new Error(message));
    },{enableHighAccuracy:false,timeout:12000,maximumAge:60000});
  });
  const pending=request.finally(()=>{pendingLocationRequest=null;});
  pendingLocationRequest=pending;
  return pending;
}

export function useDriverLocation(autoRequest=true){
  const [location,setLocation]=useState<DriverLocation|null>(()=>getSavedLocation());
  const [locationError,setLocationError]=useState('');
  const [locating,setLocating]=useState(autoRequest);
  useEffect(()=>{
    if(!autoRequest){setLocating(false);return;}
    let active=true;
    setLocating(true);
    requestDriverLocation().then(current=>{if(active){setLocation(current);setLocationError('');setLocating(false);}}).catch(error=>{if(active){setLocationError(error instanceof Error?error.message:'Location is unavailable.');setLocating(false);}});
    return()=>{active=false;};
  },[autoRequest]);
  return {location,setLocation,locationError,setLocationError,locating};
}
