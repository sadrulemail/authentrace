/**
 * The anonymous identifier this browser sends with each verification, so the platform can tell
 * "the same customer checking twice" from "a copied code scanned by many people". It is random,
 * never linked to a person, and the server stores only a salted hash of it.
 */
const DEVICE_KEY = 'authentrace.device';
const LOCATION_KEY = 'authentrace.shareLocation';

function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID needs a secure context; phones on a LAN dev server use plain http.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = randomId();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return randomId();
  }
}

export function locationSharingEnabled(): boolean {
  try {
    return localStorage.getItem(LOCATION_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setLocationSharing(enabled: boolean) {
  try {
    localStorage.setItem(LOCATION_KEY, String(enabled));
  } catch {
    // Storage may be unavailable in private browsing; the preference then lasts for this page only.
  }
}

/** Approximate position (rounded to ~1 km on the server), or null if unavailable within a few seconds. */
export function coarseLocation(): Promise<{ lat: number; lng: number } | null> {
  if (!locationSharingEnabled() || !('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 5000, maximumAge: 10 * 60_000 },
    );
  });
}
