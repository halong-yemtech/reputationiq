import type { StateCode } from "@/lib/discovery/reference";

/**
 * Real Australian suburbs, postcodes and approximate centre points, used to
 * place synthetic businesses. Geography is public reference data; every
 * business placed here is fictitious and flagged synthetic.
 */
export interface Suburb {
  suburb: string;
  city: string;
  postcode: string;
  latitude: number;
  longitude: number;
}

export const SUBURBS: Record<StateCode, readonly Suburb[]> = {
  NSW: [
    { suburb: "Sydney", city: "Sydney", postcode: "2000", latitude: -33.8688, longitude: 151.2093 },
    { suburb: "Parramatta", city: "Sydney", postcode: "2150", latitude: -33.815, longitude: 151.0011 },
    { suburb: "Chatswood", city: "Sydney", postcode: "2067", latitude: -33.7969, longitude: 151.1803 },
    { suburb: "Bondi Junction", city: "Sydney", postcode: "2022", latitude: -33.8932, longitude: 151.2477 },
    { suburb: "Liverpool", city: "Sydney", postcode: "2170", latitude: -33.92, longitude: 150.9256 },
    { suburb: "Penrith", city: "Sydney", postcode: "2750", latitude: -33.7507, longitude: 150.6877 },
    { suburb: "Newcastle", city: "Newcastle", postcode: "2300", latitude: -32.9283, longitude: 151.7817 },
    { suburb: "Wollongong", city: "Wollongong", postcode: "2500", latitude: -34.4278, longitude: 150.8931 },
    { suburb: "Gosford", city: "Central Coast", postcode: "2250", latitude: -33.4245, longitude: 151.3418 },
    { suburb: "Dubbo", city: "Dubbo", postcode: "2830", latitude: -32.2569, longitude: 148.6011 },
    { suburb: "Wagga Wagga", city: "Wagga Wagga", postcode: "2650", latitude: -35.1082, longitude: 147.3598 },
  ],
  VIC: [
    { suburb: "Melbourne", city: "Melbourne", postcode: "3000", latitude: -37.8136, longitude: 144.9631 },
    { suburb: "Richmond", city: "Melbourne", postcode: "3121", latitude: -37.823, longitude: 144.998 },
    { suburb: "St Kilda", city: "Melbourne", postcode: "3182", latitude: -37.8676, longitude: 144.9809 },
    { suburb: "Box Hill", city: "Melbourne", postcode: "3128", latitude: -37.8189, longitude: 145.1218 },
    { suburb: "Dandenong", city: "Melbourne", postcode: "3175", latitude: -37.9875, longitude: 145.2149 },
    { suburb: "Frankston", city: "Melbourne", postcode: "3199", latitude: -38.144, longitude: 145.1259 },
    { suburb: "Geelong", city: "Geelong", postcode: "3220", latitude: -38.1499, longitude: 144.3617 },
    { suburb: "Ballarat Central", city: "Ballarat", postcode: "3350", latitude: -37.5622, longitude: 143.8503 },
    { suburb: "Bendigo", city: "Bendigo", postcode: "3550", latitude: -36.757, longitude: 144.2794 },
  ],
  QLD: [
    { suburb: "Brisbane City", city: "Brisbane", postcode: "4000", latitude: -27.4698, longitude: 153.0251 },
    { suburb: "Fortitude Valley", city: "Brisbane", postcode: "4006", latitude: -27.457, longitude: 153.034 },
    { suburb: "Chermside", city: "Brisbane", postcode: "4032", latitude: -27.3858, longitude: 153.0306 },
    { suburb: "Southport", city: "Gold Coast", postcode: "4215", latitude: -27.967, longitude: 153.4 },
    { suburb: "Maroochydore", city: "Sunshine Coast", postcode: "4558", latitude: -26.66, longitude: 153.099 },
    { suburb: "Toowoomba City", city: "Toowoomba", postcode: "4350", latitude: -27.5598, longitude: 151.9507 },
    { suburb: "Townsville City", city: "Townsville", postcode: "4810", latitude: -19.259, longitude: 146.8169 },
    { suburb: "Cairns City", city: "Cairns", postcode: "4870", latitude: -16.9186, longitude: 145.7781 },
    { suburb: "Ipswich", city: "Ipswich", postcode: "4305", latitude: -27.6161, longitude: 152.76 },
  ],
  WA: [
    { suburb: "Perth", city: "Perth", postcode: "6000", latitude: -31.9505, longitude: 115.8605 },
    { suburb: "Fremantle", city: "Perth", postcode: "6160", latitude: -32.0569, longitude: 115.7439 },
    { suburb: "Joondalup", city: "Perth", postcode: "6027", latitude: -31.7448, longitude: 115.7661 },
    { suburb: "Subiaco", city: "Perth", postcode: "6008", latitude: -31.949, longitude: 115.827 },
    { suburb: "Midland", city: "Perth", postcode: "6056", latitude: -31.888, longitude: 116.01 },
    { suburb: "Mandurah", city: "Mandurah", postcode: "6210", latitude: -32.5269, longitude: 115.7217 },
    { suburb: "Bunbury", city: "Bunbury", postcode: "6230", latitude: -33.3271, longitude: 115.6414 },
    { suburb: "Geraldton", city: "Geraldton", postcode: "6530", latitude: -28.779, longitude: 114.614 },
  ],
  SA: [
    { suburb: "Adelaide", city: "Adelaide", postcode: "5000", latitude: -34.9285, longitude: 138.6007 },
    { suburb: "Glenelg", city: "Adelaide", postcode: "5045", latitude: -34.98, longitude: 138.516 },
    { suburb: "Norwood", city: "Adelaide", postcode: "5067", latitude: -34.921, longitude: 138.63 },
    { suburb: "Salisbury", city: "Adelaide", postcode: "5108", latitude: -34.76, longitude: 138.64 },
    { suburb: "Mount Gambier", city: "Mount Gambier", postcode: "5290", latitude: -37.829, longitude: 140.782 },
    { suburb: "Port Lincoln", city: "Port Lincoln", postcode: "5606", latitude: -34.726, longitude: 135.874 },
  ],
  TAS: [
    { suburb: "Hobart", city: "Hobart", postcode: "7000", latitude: -42.8821, longitude: 147.3272 },
    { suburb: "Sandy Bay", city: "Hobart", postcode: "7005", latitude: -42.894, longitude: 147.324 },
    { suburb: "Launceston", city: "Launceston", postcode: "7250", latitude: -41.4332, longitude: 147.1441 },
    { suburb: "Devonport", city: "Devonport", postcode: "7310", latitude: -41.177, longitude: 146.351 },
    { suburb: "Burnie", city: "Burnie", postcode: "7320", latitude: -41.052, longitude: 145.906 },
  ],
  ACT: [
    { suburb: "City", city: "Canberra", postcode: "2601", latitude: -35.2809, longitude: 149.13 },
    { suburb: "Belconnen", city: "Canberra", postcode: "2617", latitude: -35.239, longitude: 149.066 },
    { suburb: "Braddon", city: "Canberra", postcode: "2612", latitude: -35.271, longitude: 149.135 },
    { suburb: "Phillip", city: "Canberra", postcode: "2606", latitude: -35.345, longitude: 149.088 },
    { suburb: "Greenway", city: "Canberra", postcode: "2900", latitude: -35.416, longitude: 149.066 },
  ],
  NT: [
    { suburb: "Darwin City", city: "Darwin", postcode: "0800", latitude: -12.4634, longitude: 130.8456 },
    { suburb: "Casuarina", city: "Darwin", postcode: "0810", latitude: -12.374, longitude: 130.883 },
    { suburb: "Palmerston City", city: "Palmerston", postcode: "0830", latitude: -12.48, longitude: 130.984 },
    { suburb: "Katherine", city: "Katherine", postcode: "0850", latitude: -14.465, longitude: 132.263 },
    { suburb: "Alice Springs", city: "Alice Springs", postcode: "0870", latitude: -23.698, longitude: 133.8807 },
  ],
};

/**
 * Telephone numbers the ACMA reserves for fictitious use (drama, examples):
 * (0X) 5550 xxxx and (0X) 7010 xxxx. Synthetic businesses only ever get
 * numbers from these ranges, so no real business can be dialled by mistake.
 * States sharing an area code get disjoint slices.
 */
export const FICTITIOUS_PHONE_RANGES: Record<StateCode, { area: string; prefix: string; offset: number; size: number }> = {
  NSW: { area: "2", prefix: "5550", offset: 0, size: 500 },
  ACT: { area: "2", prefix: "7010", offset: 0, size: 500 },
  VIC: { area: "3", prefix: "5550", offset: 0, size: 500 },
  TAS: { area: "3", prefix: "7010", offset: 0, size: 500 },
  QLD: { area: "7", prefix: "5550", offset: 0, size: 500 },
  WA: { area: "8", prefix: "5550", offset: 0, size: 500 },
  SA: { area: "8", prefix: "7010", offset: 0, size: 250 },
  NT: { area: "8", prefix: "7010", offset: 5000, size: 250 },
};

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
