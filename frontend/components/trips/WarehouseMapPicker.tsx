'use client';

import { useEffect, useRef, useState } from 'react';

type Warehouse = { sourceKey: string; name: string; latitude: number | null; longitude: number | null; state: string; district: string; availabilityStatus: string };

export default function WarehouseMapPicker({ warehouses, selected, onSelect, onClose }: {
  warehouses: Warehouse[]; selected?: Warehouse | null; onSelect: (warehouse: Warehouse) => void; onClose: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const [mapError, setMapError] = useState('');
  const [pending, setPending] = useState<Warehouse | null>(selected || null);

  useEffect(() => {
    let map: any;
    let cancelled = false;
    let layer: any;
    import('leaflet').then((module) => {
      if (cancelled || !container.current) return;
      const L = module.default;
      map = L.map(container.current).setView([22.5, 79], 5);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors', maxZoom: 18,
      }).addTo(map);
      layer = L.layerGroup().addTo(map);
      const needle = search.trim().toLowerCase();
      const found: any[] = [];
      warehouses.filter((w) => w.latitude !== null && w.longitude !== null && (!needle || [w.name, w.sourceKey, w.state, w.district].some((v) => v.toLowerCase().includes(needle)))).forEach((w) => {
        const marker = L.circleMarker([w.latitude, w.longitude], {
          radius: pending?.sourceKey === w.sourceKey ? 8 : 4,
          color: pending?.sourceKey === w.sourceKey ? '#b45309' : '#14532d',
          fillOpacity: 0.8,
        }).addTo(layer);
        marker.bindPopup(`<strong>${escapeHtml(w.name)}</strong><br>${escapeHtml(w.district)}, ${escapeHtml(w.state)}<br>Availability: ${w.availabilityStatus}`);
        marker.on('click', () => setPending(w));
        found.push(marker);
      });
      if (found.length === 1) map.setView(found[0].getLatLng(), 10);
      else if (!found.length) setMapError('No located warehouses match this search.');
    }).catch(() => setMapError('Map could not be loaded. Use the warehouse search selector instead.'));
    return () => { cancelled = true; if (map) map.remove(); };
  }, [warehouses, selected?.sourceKey, pending?.sourceKey, search]);

  return <div className="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Pick warehouse on map">
    <div className="w-full max-w-4xl rounded-xl bg-white p-4 space-y-3">
      <div className="flex justify-between items-center gap-3"><div><h3 className="font-semibold">Select a warehouse on map</h3><p className="text-xs text-slate-500">Choose a real warehouse marker. Availability is unknown in this dataset.</p></div><button type="button" className="btn-ghost" onClick={onClose}>Close</button></div>
      <input className="input-field w-full" placeholder="Search name, code, district, or state" value={search} onChange={(e) => setSearch(e.target.value)} />
      {mapError && <p role="status" className="text-sm text-amber-800">{mapError}</p>}
      <div ref={container} className="h-[min(65vh,520px)] w-full rounded-lg bg-slate-100" />
      {pending && <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{pending.name} · {pending.district}, {pending.state}</span><button type="button" className="btn-primary" onClick={() => { onSelect(pending); onClose(); }}>Use this warehouse</button></div>}
      <p className="text-xs text-slate-500">{warehouses.filter((w) => w.latitude !== null && w.longitude !== null).length.toLocaleString()} dataset locations have coordinates and are shown as markers. Locations without coordinates remain selectable in the dropdown only.</p>
    </div>
  </div>;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
}
