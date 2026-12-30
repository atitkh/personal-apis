// A position in pasted text: "39.7376, -104.9808", 39°44'15.4"N 104°58'50.9"W, or a link from Google Maps, Apple Maps or OpenStreetMap.
// Read here in the page and sent nowhere.
export interface Position { lat: number; lon: number }

const NUM = String.raw`[-+]?\d{1,3}(?:\.\d+)?`;
const good = (lat: number, lon: number): Position | null => (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0) ? { lat, lon } : null);

export const isLink = (text: string) => /^\s*(https?:\/\/|geo:|[a-z0-9.-]+\.(com|gl|org|app)\/)/i.test(text);

function fromLink(text: string): Position | null {
  let s = text;
  try { s = decodeURIComponent(text); } catch { /* as it is */ }
  const ways = [
    new RegExp(`!3d(${NUM})!4d(${NUM})`, 'g'), // the place itself; the @ is only the middle of the view
    new RegExp(`mlat=(${NUM})&mlon=(${NUM})`, 'g'),
    new RegExp(`[?&](?:q|query|ll|sll|coordinate|destination|daddr|center)=(?:loc:)?(${NUM}),\\s*\\+?(${NUM})`, 'g'),
    new RegExp(`/(?:search|place|dir)/(?:[^/]*/)?(${NUM}),\\s*\\+?(${NUM})`, 'g'),
    new RegExp(`^\\s*geo:(${NUM}),(${NUM})`, 'g'),
    new RegExp(`@(${NUM}),(${NUM})`, 'g'),
    new RegExp(`#map=[\\d.]+/(${NUM})/(${NUM})`, 'g'),
  ];
  for (const way of ways) {
    const last = [...s.matchAll(way)].pop();
    const p = last && good(Number(last[1]), Number(last[2]));
    if (p) return p;
  }
  return null;
}

// Degrees, with minutes and seconds or without, and N, S, E or W on either side
const PART = String.raw`([NSEW])?\s*([-+]?\d{1,3}(?:\.\d+)?)\s*°?\s*(?:(\d{1,2}(?:\.\d+)?)\s*['′’]\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|''))?)?\s*([NSEW])?`;
const PAIR = new RegExp(`^${PART}\\s*[,;/\\s]\\s*${PART}$`, 'i');

export function positionIn(text: string): Position | null {
  if (isLink(text)) return fromLink(text);
  const m = PAIR.exec(text.trim().replace(/^[([]|[)\]]$/g, '').replace(/−/g, '-').trim());
  if (!m) return null;
  const part = (i: number) => {
    const side = (m[i] || m[i + 4] || '').toUpperCase();
    const size = Math.abs(Number(m[i + 1])) + Number(m[i + 2] || 0) / 60 + Number(m[i + 3] || 0) / 3600;
    return { side, value: m[i + 1].startsWith('-') || side === 'S' || side === 'W' ? -size : size };
  };
  const [a, b] = [part(1), part(6)];
  // "12 34" is a house number or a street; a position has decimals, degrees or letters
  if (!/[.°]/.test(text) && !(a.side && b.side)) return null;
  const turned = /[EW]/.test(a.side) || /[NS]/.test(b.side);
  if (turned && (/[NS]/.test(a.side) || /[EW]/.test(b.side))) return null;
  return turned ? good(b.value, a.value) : good(a.value, b.value);
}
