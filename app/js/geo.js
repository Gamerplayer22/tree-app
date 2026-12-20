// Finds an address on the map with OpenStreetMap's free Nominatim service.
// Their rules: at most one lookup per second, only when someone saves an address.
let last = 0;

export async function geocode(place) {
  if (!place?.address) return null;
  const q = [place.address, place.city, place.state, place.zip].filter(Boolean).join(', ');
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`, {
      headers: { 'Accept-Language': 'en' },
    });
    if (!res.ok) return null;
    const [hit] = await res.json();
    return hit ? { lat: Math.round(Number(hit.lat) * 1e6) / 1e6, lng: Math.round(Number(hit.lon) * 1e6) / 1e6 } : null;
  } catch {
    return null;
  }
}
