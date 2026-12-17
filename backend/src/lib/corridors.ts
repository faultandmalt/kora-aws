export interface CorridorMeta {
  pincode: string;
  hub_id: string;
  hub_name: string;
  city: string;
  corridor_name: string;
  center_lat: number;
  center_lng: number;
  elevation_m: number;
  default_visibility_meters: number;
  default_fog_severity: "CLEAR" | "MIST" | "MODERATE_FOG" | "DENSE_FOG" | "SEVERE_ZERO_VISIBILITY";
  default_precipitation_mm: number;
}

export const CORRIDORS: Record<string, CorridorMeta> = {
  "248001": {
    pincode: "248001",
    hub_id: "HUB-DDN-01",
    hub_name: "Dehradun Rajpur Road Hub",
    city: "Dehradun",
    corridor_name: "Dehradun Valley & Rajpur Road Corridor",
    center_lat: 30.3256,
    center_lng: 78.0437,
    elevation_m: 640,
    default_visibility_meters: 220,
    default_fog_severity: "MODERATE_FOG",
    default_precipitation_mm: 0.0
  },
  "248179": {
    pincode: "248179",
    hub_id: "HUB-MSR-01",
    hub_name: "Mussoorie Library Chowk Micro-Hub",
    city: "Mussoorie",
    corridor_name: "Mussoorie Ghat & Library Chowk Corridor",
    center_lat: 30.4368,
    center_lng: 78.0812,
    elevation_m: 2005,
    default_visibility_meters: 65,
    default_fog_severity: "DENSE_FOG",
    default_precipitation_mm: 0.2
  },
  "249201": {
    pincode: "249201",
    hub_id: "HUB-RKS-01",
    hub_name: "Rishikesh Tapovan Hub",
    city: "Rishikesh",
    corridor_name: "Rishikesh Ganga Valley & Tapovan Corridor",
    center_lat: 30.1089,
    center_lng: 78.2932,
    elevation_m: 372,
    default_visibility_meters: 140,
    default_fog_severity: "MODERATE_FOG",
    default_precipitation_mm: 0.1
  },
  "110001": {
    pincode: "110001",
    hub_id: "HUB-DEL-01",
    hub_name: "New Delhi Connaught Place Hub",
    city: "Delhi-NCR",
    corridor_name: "Central Delhi Connaught Place & Paharganj Corridor",
    center_lat: 28.6315,
    center_lng: 77.2167,
    elevation_m: 216,
    default_visibility_meters: 95,
    default_fog_severity: "DENSE_FOG",
    default_precipitation_mm: 0.0
  }
};

export function findCorridorByPincode(pincode?: string | null): CorridorMeta | null {
  if (!pincode) return null;
  return CORRIDORS[pincode] || null;
}

export function findCorridorByHubId(hubId?: string | null): CorridorMeta | null {
  if (!hubId) return null;
  return Object.values(CORRIDORS).find((c) => c.hub_id === hubId) || null;
}

export function resolveCorridor(pincode?: string | null, hubId?: string | null): CorridorMeta | null {
  return findCorridorByPincode(pincode) || findCorridorByHubId(hubId);
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function nowIstIso(): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date());
  return `${parts.replace(" ", "T")}+05:30`;
}

export function todayIstDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

export function tomorrowIstDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(Date.now() + 86400 * 1000));
}
