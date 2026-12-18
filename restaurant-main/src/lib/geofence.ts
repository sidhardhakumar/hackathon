import { supabase } from '@/lib/supabase';

export interface GeofenceCheckResult {
  allowed: boolean;
  reason: string;
  message: string;
  distanceMeters?: number;
}

export async function verifyDeviceInGeofence(): Promise<GeofenceCheckResult> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return {
      allowed: false,
      reason: 'gps_unavailable',
      message: 'GPS is unavailable on this device. Location verification is required to scan and check in.',
    };
  }

  const getPosition = (enableHighAccuracy: boolean, timeout: number) =>
    new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy,
        timeout,
        maximumAge: 0,
      });
    });

  const fetchFreshPosition = async (): Promise<GeolocationPosition> => {
    try {
      return await getPosition(true, 12000);
    } catch (err) {
      const geoErr = err as GeolocationPositionError | undefined;
      if (geoErr?.code === 3) {
        console.debug('[geofence] High-accuracy GPS timed out (code 3); retrying with standard accuracy.');
        return await getPosition(false, 10000);
      }
      throw err;
    }
  };

  let position: GeolocationPosition;
  try {
    position = await fetchFreshPosition();
  } catch (err) {
    const geoErr = err as GeolocationPositionError | undefined;
    if (geoErr?.code === 1) {
      return {
        allowed: false,
        reason: 'permission_denied',
        message: 'Location permission was denied. Please enable GPS access to use the table scanner.',
      };
    }
    if (geoErr?.code === 3) {
      return {
        allowed: false,
        reason: 'gps_timeout',
        message: 'GPS location request timed out. Please move to an open area and try again.',
      };
    }
    return {
      allowed: false,
      reason: 'gps_unavailable',
      message: 'Unable to determine your GPS location. Please ensure location services are enabled and try again.',
    };
  }

  console.debug('[geofence] detected coordinates:', {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy: position.coords.accuracy,
  });

  try {
    const callVerifyRpc = (pos: GeolocationPosition) =>
      supabase.rpc('verify_geofence_access', {
        p_lat: pos.coords.latitude,
        p_lng: pos.coords.longitude,
        p_accuracy: pos.coords.accuracy,
        p_timestamp: Date.now(),
      });

    let { data, error } = await callVerifyRpc(position);

    if (!error && (data as { reason?: string } | null)?.reason === 'stale_timestamp_replay') {
      console.debug('[geofence] stale_timestamp_replay returned; re-fetching GPS and retrying once.');
      position = await fetchFreshPosition();
      ({ data, error } = await callVerifyRpc(position));
    }

    if (error || !data) {
      console.error('[geofence] verify_geofence_access failed:', error?.code, error?.message);
      const isMissingRpc =
        error?.code === 'PGRST202' ||
        /Could not find the function/i.test(error?.message ?? '');
      return {
        allowed: false,
        reason: isMissingRpc ? 'rpc_not_deployed' : 'verification_failed',
        message: isMissingRpc
          ? 'Location verification service is not initialized on the database yet. Please apply the geofence migration.'
          : 'Could not verify your location with the server. Access denied.',
      };
    }

    const res = data as {
      allowed?: boolean;
      reason?: string;
      distance_meters?: number;
      accuracy_meters?: number;
      max_accuracy_meters?: number;
      radius_meters?: number;
    };
    console.debug('[geofence] server verification result:', {
      allowed: res.allowed,
      reason: res.reason,
      distance_meters: res.distance_meters,
      radius_meters: res.radius_meters,
    });
    if (!res.allowed) {
      let message = 'You are outside the authorized premises.';
      if (res.reason === 'inaccurate_gps') {
        const acc = res.accuracy_meters != null ? ` (${res.accuracy_meters}m` : '';
        const maxAcc = res.max_accuracy_meters != null ? ` / max ${res.max_accuracy_meters}m)` : acc ? ')' : '';
        message = `GPS accuracy is too low${acc}${maxAcc}. Please enable high-accuracy location and try again.`;
      } else if (res.reason === 'stale_timestamp_replay') {
        message = 'Location timestamp expired. Please try scanning again.';
      } else if (res.distance_meters != null) {
        const radiusInfo = res.radius_meters != null ? ` (allowed radius: ${res.radius_meters}m)` : '';
        message = `Geo-location is not allowed. You are ${res.distance_meters}m away from the restaurant${radiusInfo}. Please move inside the restaurant boundary.`;
      }
      return {
        allowed: false,
        reason: res.reason ?? 'outside_boundary',
        distanceMeters: res.distance_meters,
        message,
      };
    }

    return {
      allowed: true,
      reason: res.reason ?? 'inside_boundary',
      distanceMeters: res.distance_meters,
      message: 'Location verified.',
    };
  } catch {
    return {
      allowed: false,
      reason: 'network_error',
      message: 'Location verification failed due to a connection error.',
    };
  }
}
