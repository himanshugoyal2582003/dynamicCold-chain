'use client';

/**
 * Checks whether a Leaflet Map instance still has an active DOM pane and container.
 */
export function isLeafletMapAlive(map: any): boolean {
  return Boolean(map && map._mapPane && map._container && map._container._leaflet_id);
}

/**
 * Guards Leaflet zoom animation callbacks against running after `map.remove()` deletes `_mapPane`.
 * Leaflet 1.9.x schedules a 250ms `_onZoomTransitionEnd` timer and `requestAnimFrame` zoom callbacks
 * that are not cancelled by `map.remove()`, which otherwise crash reading `_leaflet_pos`.
 */
export function guardLeafletMap<T>(map: T): T {
  const m = map as any;
  if (!m) return map;

  const origOnZoomTransitionEnd = m._onZoomTransitionEnd;
  if (typeof origOnZoomTransitionEnd === 'function') {
    m._onZoomTransitionEnd = function (...args: any[]) {
      if (!this._mapPane || !this._animatingZoom) return;
      return origOnZoomTransitionEnd.apply(this, args);
    };
  }

  const origAnimateZoom = m._animateZoom;
  if (typeof origAnimateZoom === 'function') {
    m._animateZoom = function (...args: any[]) {
      if (!this._mapPane) return;
      return origAnimateZoom.apply(this, args);
    };
  }

  return map;
}

/**
 * Stops in-flight animations, clears zoom transition flags, and safely removes a Leaflet Map.
 */
export function safeRemoveLeafletMap(map: any): void {
  if (!map) return;

  map._animatingZoom = false;
  try {
    map._stop?.();
  } catch {
    // Ignore errors when map animations are already torn down
  }
  map._animatingZoom = false;

  try {
    if (map._mapPane || map._container?._leaflet_id) {
      map.remove();
    }
  } catch {
    // Ignore errors if the DOM container was already detached
  }
  map._animatingZoom = false;
}
