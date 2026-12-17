import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/context/ToastContext';
import { MapPin, Search, RotateCcw, Save, ShieldCheck } from 'lucide-react';

interface GeofenceConfig {
  id: number;
  location_name: string;
  shape: 'circle' | 'rectangle';
  latitude: number;
  longitude: number;
  radius_meters: number;
  min_lat: number | null;
  max_lat: number | null;
  min_lng: number | null;
  max_lng: number | null;
  enabled: boolean;
  updated_at: string;
  updated_by: string | null;
}

const DEFAULT_LAT = 16.523862;
const DEFAULT_LNG = 80.613562;
const DEFAULT_NAME = 'PSCMR College of Engineering & Technology, Vijayawada';

export default function AdminGeofenceTab() {
  const { notify } = useToast();
  const [saved, setSaved] = useState<GeofenceConfig | null>(null);
  const [locationName, setLocationName] = useState(DEFAULT_NAME);
  const [lat, setLat] = useState(DEFAULT_LAT);
  const [lng, setLng] = useState(DEFAULT_LNG);
  const [shape, setShape] = useState<'circle' | 'rectangle'>('circle');
  const [radius, setRadius] = useState(150);
  const [enabled, setEnabled] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadConfig = useCallback(async () => {
    const { data, error } = await supabase.from('hotel_geofence').select('*').eq('id', 1).maybeSingle();
    if (!error && data) {
      const cfg = data as GeofenceConfig;
      setSaved(cfg);
      setLocationName(cfg.location_name || DEFAULT_NAME);
      setLat(Number(cfg.latitude));
      setLng(Number(cfg.longitude));
      setShape(cfg.shape);
      setRadius(Number(cfg.radius_meters));
      setEnabled(cfg.enabled);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(searchQuery.trim())}`
      );
      const results = (await res.json()) as { lat: string; lon: string; display_name: string }[];
      if (results.length > 0) {
        setLat(Number(results[0].lat));
        setLng(Number(results[0].lon));
        setLocationName(results[0].display_name.split(',').slice(0, 3).join(', '));
        notify('Location found on map. Click Save Location to apply.', 'info');
      } else {
        notify('No matching location found.', 'error');
      }
    } catch {
      notify('Could not search location.', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleSave = async (label: string) => {
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    const parsedRadius = Number(radius);
    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) || !Number.isFinite(parsedRadius) || parsedRadius <= 0) {
      notify('Please enter valid numeric latitude, longitude, and radius values.', 'error');
      return;
    }
    if (!window.confirm(`Confirm activating new geofence boundary (${label}) at ${parsedLat.toFixed(6)}, ${parsedLng.toFixed(6)}?`)) {
      return;
    }
    setSaving(true);
    try {
      const deltaLat = parsedRadius / 111320;
      const deltaLng = parsedRadius / (111320 * Math.cos((parsedLat * Math.PI) / 180));
      const { data, error } = await supabase.rpc('admin_update_geofence', {
        p_shape: shape,
        p_latitude: parsedLat,
        p_longitude: parsedLng,
        p_radius_meters: parsedRadius,
        p_min_lat: shape === 'rectangle' ? parsedLat - deltaLat : null,
        p_max_lat: shape === 'rectangle' ? parsedLat + deltaLat : null,
        p_min_lng: shape === 'rectangle' ? parsedLng - deltaLng : null,
        p_max_lng: shape === 'rectangle' ? parsedLng + deltaLng : null,
        p_enabled: enabled,
        p_location_name: locationName,
      });
      if (error) {
        notify('Failed to update geofence. Previous location remains active.', 'error');
        return;
      }
      setSaved(data as GeofenceConfig);
      notify('Geofence updated and active across all scanners.', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!window.confirm(`Reset geofence to default (${DEFAULT_NAME})?`)) return;
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('admin_reset_geofence');
      if (error) {
        notify('Failed to reset geofence.', 'error');
        return;
      }
      const cfg = data as GeofenceConfig;
      setSaved(cfg);
      setLocationName(cfg.location_name);
      setLat(Number(cfg.latitude));
      setLng(Number(cfg.longitude));
      setShape(cfg.shape);
      setRadius(Number(cfg.radius_meters));
      setEnabled(cfg.enabled);
      notify('Geofence reset to PSCMR College of Engineering & Technology, Vijayawada.', 'success');
    } finally {
      setSaving(false);
    }
  };

  const bbox = `${lng - 0.005},${lat - 0.005},${lng + 0.005},${lat + 0.005}`;

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
            <MapPin className="w-5 h-5 text-brand-500" /> Geofence Location Management
          </h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            Active: <span className="font-medium text-zinc-700 dark:text-zinc-300">{saved?.location_name ?? DEFAULT_NAME}</span>{' '}
            ({(saved?.latitude ?? DEFAULT_LAT).toFixed(6)}, {(saved?.longitude ?? DEFAULT_LNG).toFixed(6)} · {saved?.radius_meters ?? 150}m {saved?.shape ?? 'circle'})
          </p>
          {saved?.updated_at && (
            <p className="text-[11px] text-zinc-400">
              Last updated: {new Date(saved.updated_at).toLocaleString()} {saved.updated_by ? `by ${saved.updated_by.slice(0, 8)}` : ''}
            </p>
          )}
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-brand-500" />
          Geofencing Enabled
        </label>
      </div>

      {/* Search */}
      <form onSubmit={handleSearch} className="flex gap-2">
        <input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search location (e.g. PSCMR College, Vijayawada)..."
          className="flex-1 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white focus:outline-none"
        />
        <button
          type="submit"
          disabled={searching}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold"
        >
          <Search className="w-4 h-4" /> {searching ? 'Searching...' : 'Search'}
        </button>
      </form>

      {/* OpenStreetMap Preview */}
      <div className="rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 h-64">
        <iframe
          title="Geofence Map"
          className="w-full h-full border-0"
          src={`https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lng}`}
        />
      </div>

      {/* Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="lg:col-span-2">
          <label className="text-xs text-zinc-500 block mb-1">Location Name</label>
          <input
            value={locationName}
            onChange={(e) => setLocationName(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white"
          />
        </div>
        <div>
          <label className="text-xs text-zinc-500 block mb-1">Latitude</label>
          <input
            type="number"
            step="0.000001"
            value={lat}
            onChange={(e) => setLat(Number(e.target.value))}
            className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white"
          />
        </div>
        <div>
          <label className="text-xs text-zinc-500 block mb-1">Longitude</label>
          <input
            type="number"
            step="0.000001"
            value={lng}
            onChange={(e) => setLng(Number(e.target.value))}
            className="w-full px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white"
          />
        </div>
        <div>
          <label className="text-xs text-zinc-500 block mb-1">Radius (m) &amp; Shape</label>
          <div className="flex gap-1.5">
            <input
              type="number"
              min={10}
              max={50000}
              value={radius}
              onChange={(e) => setRadius(Number(e.target.value))}
              className="w-24 px-2 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-white"
            />
            <select
              value={shape}
              onChange={(e) => setShape(e.target.value as 'circle' | 'rectangle')}
              className="flex-1 px-2 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs text-zinc-900 dark:text-white"
            >
              <option value="circle">Circle</option>
              <option value="rectangle">Rectangle</option>
            </select>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={saving}
          onClick={() => handleSave('Save Location')}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold disabled:opacity-50"
        >
          <Save className="w-4 h-4" /> Save Location
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => handleSave('Update Boundary')}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-500 hover:bg-blue-600 text-white text-xs font-semibold disabled:opacity-50"
        >
          <ShieldCheck className="w-4 h-4" /> Update Boundary
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={handleReset}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-semibold disabled:opacity-50"
        >
          <RotateCcw className="w-4 h-4" /> Reset to Default
        </button>
      </div>
    </div>
  );
}
