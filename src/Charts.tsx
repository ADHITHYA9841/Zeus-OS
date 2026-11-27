import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

type DemandPoint = { time: string; demand: number; capacity: number };
type FleetPoint = { hour: string; soc: number; energy: number; grid: number };

export default function Charts({ type, data }: { type: 'demand'; data: DemandPoint[] } | { type: 'fleet'; data: FleetPoint[] }) {
  if (type === 'fleet') {
    return <ResponsiveContainer width="100%" height="100%"><AreaChart data={data}><CartesianGrid strokeDasharray="3 3"/><XAxis dataKey="hour" interval={3}/><YAxis/><Tooltip/><Area type="monotone" dataKey="soc" stroke="#2563eb" fill="#2563eb" fillOpacity={0.12}/><Area type="monotone" dataKey="energy" stroke="#16a34a" fill="#16a34a" fillOpacity={0.12}/></AreaChart></ResponsiveContainer>;
  }
  return <ResponsiveContainer width="100%" height="100%"><AreaChart data={data} margin={{top:8,right:4,left:-24,bottom:0}}><defs><linearGradient id="demandFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#2563eb" stopOpacity={0.15}/><stop offset="95%" stopColor="#2563eb" stopOpacity={0}/></linearGradient><linearGradient id="capacityFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#94a3b8" stopOpacity={0.12}/><stop offset="95%" stopColor="#94a3b8" stopOpacity={0}/></linearGradient></defs><CartesianGrid vertical={false} stroke="#eef2f6"/><XAxis dataKey="time" axisLine={false} tickLine={false} tick={{fill:'#94a3b8',fontSize:11}} dy={10}/><YAxis axisLine={false} tickLine={false} tick={{fill:'#94a3b8',fontSize:11}} tickFormatter={value=>`${value}%`}/><Tooltip contentStyle={{border:'1px solid #e2e8f0',borderRadius:10,fontSize:12}}/><Area type="monotone" dataKey="capacity" stroke="#94a3b8" strokeWidth={2} strokeDasharray="4 4" fill="url(#capacityFill)"/><Area type="monotone" dataKey="demand" stroke="#2563eb" strokeWidth={2.5} fill="url(#demandFill)"/></AreaChart></ResponsiveContainer>;
}
