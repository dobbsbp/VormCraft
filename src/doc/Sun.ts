import type { Vec3 } from '../core/math/vec3';

/**
 * Where the sun is, for the shadows: worked out from the clock time, the day, the place and which
 * way north is. Saved with the design (and its scenes), and undoable.
 */
export interface Sun {
  /** Shadows are shown. */
  on: boolean;
  /** 1–12. */
  month: number;
  day: number;
  /** Clock time at the place, in minutes after midnight (summer time included). */
  minutes: number;
  place: Place;
  /** How far north is turned clockwise from the green axis, seen from above, in degrees. */
  north: number;
}

export interface Place {
  /** Degrees, north positive. */
  latitude: number;
  /** Degrees, east positive. */
  longitude: number;
  /** The clock there: a time zone name ("Asia/Jakarta"). */
  zone: string;
}

/** The year the days are taken from: only summer time's dates depend on it, by a few days. */
const YEAR = 2027;
const DAY_MS = 86_400_000;
const rad = Math.PI / 180;

export const daysIn = (month: number): number => new Date(Date.UTC(YEAR, month, 0)).getUTCDate();

/** The day's number in the year, 0 for 1 January; and back. */
export const dayOfYear = (month: number, day: number): number => Math.round((Date.UTC(YEAR, month - 1, day) - Date.UTC(YEAR, 0, 1)) / DAY_MS);
export function dayFromNumber(n: number): { month: number; day: number } {
  const d = new Date(Date.UTC(YEAR, 0, 1 + n));
  return { month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const clocks = new Map<string, Intl.DateTimeFormat | null>();

function clock(zone: string): Intl.DateTimeFormat | null {
  let c = clocks.get(zone);
  if (c === undefined) {
    try {
      c = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    } catch {
      c = null;
    }
    clocks.set(zone, c);
  }
  return c;
}

export const isZone = (zone: string): boolean => zone !== '' && clock(zone) !== null;

/** How many minutes the clock at a place is ahead of UTC at that clock time. */
export function zoneOffset(place: Place, month: number, day: number, minutes: number): number {
  const c = clock(place.zone);
  // A zone this computer does not know: the one its longitude would have.
  if (!c) return Math.round(place.longitude / 15) * 60;
  const wanted = Date.UTC(YEAR, month - 1, day, 0, minutes);
  const offsetAt = (utc: number) => {
    const p = Object.fromEntries(c.formatToParts(utc).map((x) => [x.type, Number(x.value)]));
    return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - utc) / 60_000;
  };
  // The offset at about that moment, then at that moment itself (they differ only around a change of clocks).
  return offsetAt(wanted - offsetAt(wanted) * 60_000);
}

/** The sun's declination (radians) and how far sundials are ahead of clocks (minutes): NOAA's formulas. */
function season(month: number, day: number): { declination: number; equation: number } {
  const g = ((2 * Math.PI) / 365) * (dayOfYear(month, day) + 0.5);
  return {
    declination: 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g),
    equation: 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g)),
  };
}

/** How high the sun is, and its compass direction (clockwise from north), in degrees. */
export function sunPosition(s: Sun): { altitude: number; azimuth: number } {
  const { declination, equation } = season(s.month, s.day);
  const solar = s.minutes + equation + 4 * s.place.longitude - zoneOffset(s.place, s.month, s.day, s.minutes);
  const hour = (solar / 4 - 180) * rad;
  const lat = s.place.latitude * rad;
  // East, north and up.
  const e = -Math.cos(declination) * Math.sin(hour);
  const n = Math.sin(declination) * Math.cos(lat) - Math.cos(declination) * Math.sin(lat) * Math.cos(hour);
  const u = Math.sin(declination) * Math.sin(lat) + Math.cos(declination) * Math.cos(lat) * Math.cos(hour);
  return { altitude: Math.asin(Math.max(-1, Math.min(1, u))) / rad, azimuth: ((Math.atan2(e, n) / rad) % 360 + 360) % 360 };
}

/** The direction to the sun in the model (unit length; Z is up, north the green axis unless turned). */
export function sunDirection(s: Sun): Vec3 {
  const { altitude, azimuth } = sunPosition(s);
  const a = (azimuth + s.north) * rad;
  const flat = Math.cos(altitude * rad);
  return [flat * Math.sin(a), flat * Math.cos(a), Math.sin(altitude * rad)];
}

/** Clock times of sunrise and sunset (minutes after midnight), or that the sun stays up or down all day. */
export function sunTimes(s: Sun): { rise: number; set: number } | 'up' | 'down' {
  const { declination, equation } = season(s.month, s.day);
  const lat = s.place.latitude * rad;
  // The sun's edge shows, bent by the air, when its middle is 0.833° below the horizon.
  const c = (Math.sin(-0.833 * rad) - Math.sin(lat) * Math.sin(declination)) / (Math.cos(lat) * Math.cos(declination));
  if (c >= 1) return 'down';
  if (c <= -1) return 'up';
  const half = (Math.acos(c) / rad) * 4;
  const noon = 720 - equation - 4 * s.place.longitude + zoneOffset(s.place, s.month, s.day, 720);
  const wrap = (m: number) => ((Math.round(m) % 1440) + 1440) % 1440;
  return { rise: wrap(noon - half), set: wrap(noon + half) };
}

/** The sun settings as given if they are valid (from a file), else null. */
export function validSun(v: unknown): Sun | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Partial<Sun>;
  const p = s.place as Partial<Place> | undefined;
  const within = (x: unknown, min: number, max: number): x is number => typeof x === 'number' && x >= min && x <= max;
  if (typeof s.on !== 'boolean' || !within(s.month, 1, 12) || !Number.isInteger(s.month) || !within(s.day, 1, daysIn(s.month)) || !Number.isInteger(s.day)) return null;
  if (!within(s.minutes, 0, 1439) || !within(s.north, -360, 360)) return null;
  if (!p || !within(p.latitude, -90, 90) || !within(p.longitude, -180, 180) || typeof p.zone !== 'string') return null;
  return { on: s.on, month: s.month, day: s.day, minutes: s.minutes, place: { latitude: p.latitude, longitude: p.longitude, zone: p.zone }, north: s.north };
}

export const sameSun = (a: Sun | null, b: Sun | null): boolean => JSON.stringify(validSun(a)) === JSON.stringify(validSun(b));

/** A city to choose the place by. The country's name comes from the computer, in the app's language. */
export interface City extends Place {
  name: string;
  /** Two-letter country code. */
  country: string;
}

const city = (country: string, name: string, latitude: number, longitude: number, zone: string): City => ({ country, name, latitude, longitude, zone });

export const CITIES: readonly City[] = [
  city('AR', 'Buenos Aires', -34.6, -58.38, 'America/Argentina/Buenos_Aires'),
  city('AT', 'Wien', 48.21, 16.37, 'Europe/Vienna'),
  city('AU', 'Perth', -31.95, 115.86, 'Australia/Perth'),
  city('AU', 'Sydney', -33.87, 151.21, 'Australia/Sydney'),
  city('BR', 'São Paulo', -23.55, -46.63, 'America/Sao_Paulo'),
  city('CA', 'Toronto', 43.65, -79.38, 'America/Toronto'),
  city('CA', 'Vancouver', 49.28, -123.12, 'America/Vancouver'),
  city('CH', 'Zürich', 47.37, 8.54, 'Europe/Zurich'),
  city('CL', 'Santiago', -33.45, -70.67, 'America/Santiago'),
  city('CN', 'Beijing', 39.9, 116.41, 'Asia/Shanghai'),
  city('CN', 'Shanghai', 31.23, 121.47, 'Asia/Shanghai'),
  city('CO', 'Bogotá', 4.71, -74.07, 'America/Bogota'),
  city('DE', 'Berlin', 52.52, 13.4, 'Europe/Berlin'),
  city('EG', 'Cairo', 30.04, 31.24, 'Africa/Cairo'),
  city('ES', 'Madrid', 40.42, -3.7, 'Europe/Madrid'),
  city('FR', 'Paris', 48.86, 2.35, 'Europe/Paris'),
  city('GB', 'London', 51.51, -0.13, 'Europe/London'),
  city('HR', 'Zagreb', 45.81, 15.98, 'Europe/Zagreb'),
  city('ID', 'Jakarta', -6.21, 106.85, 'Asia/Jakarta'),
  city('ID', 'Denpasar', -8.65, 115.22, 'Asia/Makassar'),
  city('ID', 'Jayapura', -2.53, 140.72, 'Asia/Jayapura'),
  city('IN', 'Delhi', 28.61, 77.21, 'Asia/Kolkata'),
  city('IT', 'Roma', 41.9, 12.5, 'Europe/Rome'),
  city('JP', 'Tokyo', 35.68, 139.69, 'Asia/Tokyo'),
  city('KE', 'Nairobi', -1.29, 36.82, 'Africa/Nairobi'),
  city('KR', 'Seoul', 37.57, 126.98, 'Asia/Seoul'),
  city('MX', 'Ciudad de México', 19.43, -99.13, 'America/Mexico_City'),
  city('MY', 'Kuala Lumpur', 3.14, 101.69, 'Asia/Kuala_Lumpur'),
  city('NG', 'Lagos', 6.52, 3.38, 'Africa/Lagos'),
  city('NL', 'Amsterdam', 52.37, 4.9, 'Europe/Amsterdam'),
  city('NZ', 'Auckland', -36.85, 174.76, 'Pacific/Auckland'),
  city('PE', 'Lima', -12.05, -77.04, 'America/Lima'),
  city('PH', 'Manila', 14.6, 120.98, 'Asia/Manila'),
  city('PL', 'Warszawa', 52.23, 21.01, 'Europe/Warsaw'),
  city('PT', 'Lisboa', 38.72, -9.14, 'Europe/Lisbon'),
  city('RU', 'Moscow', 55.76, 37.62, 'Europe/Moscow'),
  city('RU', 'Novosibirsk', 55.03, 82.92, 'Asia/Novosibirsk'),
  city('SE', 'Stockholm', 59.33, 18.07, 'Europe/Stockholm'),
  city('SG', 'Singapore', 1.35, 103.82, 'Asia/Singapore'),
  city('TH', 'Bangkok', 13.76, 100.5, 'Asia/Bangkok'),
  city('TR', 'İstanbul', 41.01, 28.98, 'Europe/Istanbul'),
  city('UA', 'Kyiv', 50.45, 30.52, 'Europe/Kyiv'),
  city('AE', 'Dubai', 25.2, 55.27, 'Asia/Dubai'),
  city('US', 'Chicago', 41.88, -87.63, 'America/Chicago'),
  city('US', 'Denver', 39.74, -104.99, 'America/Denver'),
  city('US', 'Honolulu', 21.31, -157.86, 'Pacific/Honolulu'),
  city('US', 'Los Angeles', 34.05, -118.24, 'America/Los_Angeles'),
  city('US', 'New York', 40.71, -74.01, 'America/New_York'),
  city('VN', 'Hà Nội', 21.03, 105.85, 'Asia/Bangkok'),
  city('VN', 'Hồ Chí Minh', 10.82, 106.63, 'Asia/Ho_Chi_Minh'),
  city('ZA', 'Johannesburg', -26.2, 28.05, 'Africa/Johannesburg'),
];

const placeOf = ({ latitude, longitude, zone }: Place): Place => ({ latitude, longitude, zone });
export const cityOf = (p: Place): City | undefined => CITIES.find((c) => c.latitude === p.latitude && c.longitude === p.longitude && c.zone === p.zone);

/** The place to start with: a city in this computer's time zone, else one whose clock agrees with it. */
export function guessPlace(zone = Intl.DateTimeFormat().resolvedOptions().timeZone): Place {
  // Zones have older names too (Asia/Calcutta), which some browsers still give.
  const same = (z: string) => clock(z)?.resolvedOptions().timeZone;
  const clocks = (z: string) => [1, 7].map((m) => zoneOffset({ latitude: 0, longitude: 0, zone: z }, m, 1, 720)).join();
  const found = CITIES.find((c) => c.zone === zone) ?? CITIES.find((c) => isZone(zone) && same(c.zone) === same(zone)) ?? CITIES.find((c) => isZone(zone) && clocks(c.zone) === clocks(zone));
  return placeOf(found ?? CITIES.find((c) => c.name === 'London')!);
}

/** Shadows as they start in a design that has none yet: a clear morning, in the summer of the place. */
export function startingSun(place = guessPlace()): Sun {
  return { on: true, month: place.latitude < 0 ? 12 : 6, day: 21, minutes: 10 * 60, place, north: 0 };
}
