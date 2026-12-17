export interface CorridorMeta {
  pincode: string;
  hub_id: string;
  hub_name: string;
  city: string;
  corridor_name: string;
  center_lat: number;
  center_lng: number;
}

export const CORRIDORS: Record<string, CorridorMeta> = {
  "248001": {
    pincode: "248001",
    hub_id: "HUB-DDN-01",
    hub_name: "Dehradun Rajpur Road Hub",
    city: "Dehradun",
    corridor_name: "Dehradun Valley & Rajpur Road Corridor",
    center_lat: 30.3256,
    center_lng: 78.0437
  },
  "248179": {
    pincode: "248179",
    hub_id: "HUB-MSR-01",
    hub_name: "Mussoorie Library Chowk Micro-Hub",
    city: "Mussoorie",
    corridor_name: "Mussoorie Ghat & Library Chowk Corridor",
    center_lat: 30.4368,
    center_lng: 78.0812
  },
  "249201": {
    pincode: "249201",
    hub_id: "HUB-RKS-01",
    hub_name: "Rishikesh Tapovan Hub",
    city: "Rishikesh",
    corridor_name: "Rishikesh Ganga Valley & Tapovan Corridor",
    center_lat: 30.1089,
    center_lng: 78.2932
  },
  "110001": {
    pincode: "110001",
    hub_id: "HUB-DEL-01",
    hub_name: "New Delhi Connaught Place Hub",
    city: "Delhi-NCR",
    corridor_name: "Central Delhi Connaught Place & Paharganj Corridor",
    center_lat: 28.6315,
    center_lng: 77.2167
  }
};

export function getCorridorByPincode(pincode?: string): CorridorMeta {
  if (pincode && CORRIDORS[pincode]) return CORRIDORS[pincode];
  return CORRIDORS["248179"];
}

export function getCorridorByHubId(hubId?: string): CorridorMeta {
  const match = Object.values(CORRIDORS).find((c) => c.hub_id === hubId);
  return match || CORRIDORS["248179"];
}
