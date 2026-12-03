/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { parseCommuteFilter } from '../../components/transit/travelTimeFormat.js';

/**
 * Calculates the great-circle distance between two points on a sphere using the Haversine formula.
 *
 * I'm using the Haversine formula here because it accounts for the Earth's curvature.
 * By calculating the central angle (c) between two points and multiplying it by the Earth's radius (R ≈ 6371km),
 * we get a pretty accurate straight-line distance. It's basically some trigonometry involving
 * sines and cosines of the latitudes and longitudes to find the chord length (a) first.
 *
 * @param {number} lat1 - Latitude of the first point
 * @param {number} lon1 - Longitude of the first point
 * @param {number} lat2 - Latitude of the second point
 * @param {number} lon2 - Longitude of the second point
 * @returns {number} Distance in meters, rounded to one decimal place
 */
export const distanceMeters = (lat1, lon1, lat2, lon2) => {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;

  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dPhi = toRad(lat2 - lat1);
  const dLambda = toRad(lon2 - lon1);

  const a =
    Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c * 10) / 10;
};

/**
 * Coordinates are compared at six decimals, about 11 cm. Two listings geocoded to the same address
 * come back with byte-identical coordinates, so this only guards against float noise - listings a
 * few metres apart stay separate pins.
 */
const POSITION_PRECISION = 6;

/**
 * Groups listings that sit on the exact same spot.
 *
 * Several flats in one building, or a whole town's worth of listings that could only be geocoded to
 * the town centre, end up as one pin with the others hidden underneath it. Grouping them lets a
 * single marker page through all of them.
 *
 * Listings without usable coordinates are dropped - they have no place on the map.
 *
 * @param {Array<{latitude: number, longitude: number}>} listings
 * @returns {Array<{lat: number, lng: number, listings: object[]}>} Groups in the order their first
 * listing appeared.
 */
export const groupListingsByPosition = (listings) => {
  const groups = new Map();

  for (const listing of listings || []) {
    const { latitude, longitude } = listing;
    if (latitude == null || longitude == null || latitude === -1 || longitude === -1) {
      continue;
    }

    const key = `${latitude.toFixed(POSITION_PRECISION)},${longitude.toFixed(POSITION_PRECISION)}`;
    const group = groups.get(key);
    if (group) {
      group.listings.push(listing);
    } else {
      groups.set(key, { lat: latitude, lng: longitude, listings: [listing] });
    }
  }

  return [...groups.values()];
};

/**
 * Generates an array of coordinates representing a circle on a map.
 *
 * To get this circle right, I'm approximating it with a polygon of 64 points.
 * Since the Earth isn't flat, I have to adjust the longitude distance based on the latitude
 * using the cosine of the latitude. The formula for the points is basically:
 * x = center_lon + radius_lon * cos(theta)
 * y = center_lat + radius_lat * sin(theta)
 * where theta ranges from 0 to 2π. This handles the slight "squishing" of distances as you move away from the equator.
 *
 * @param {number[]} center - [longitude, latitude] of the center
 * @param {number} radiusInKm - Radius of the circle in kilometers
 * @param {number} [points=64] - Number of points to generate for the polygon
 * @returns {number[][]} Array of [longitude, latitude] coordinates
 */
export const generateCircleCoords = (center, radiusInKm, points = 64) => {
  const [longitude, latitude] = center;
  const coords = [];

  // 1 degree of latitude is roughly 110.574 km
  // 1 degree of longitude is roughly 111.32 km * cos(latitude)
  const distanceX = radiusInKm / (111.32 * Math.cos((latitude * Math.PI) / 180));
  const distanceY = radiusInKm / 110.574;

  for (let i = 0; i < points; i++) {
    const theta = (i / points) * (2 * Math.PI);
    const x = distanceX * Math.cos(theta);
    const y = distanceY * Math.sin(theta);
    coords.push([longitude + x, latitude + y]);
  }
  // Close the polygon
  coords.push(coords[0]);

  return coords;
};

/**
 * Calculates the bounding box for a given center and radius.
 *
 * I'm calculating the bounds by offsetting the center coordinates by the radius.
 * Again, using the 110.574 km per degree latitude and the cosine-adjusted longitude
 * to make sure the bounds actually contain the circle, even at our latitudes.
 * I've added a bit of padding (15% by default) to make sure everything fits nicely on the screen.
 *
 * @param {number[]} center - [longitude, latitude] of the center
 * @param {number} radiusInKm - Radius in kilometers
 * @param {number} [padding=0.15] - Percentage of padding to add
 * @returns {number[][]} Bounding box coordinates [[minLon, minLat], [maxLon, maxLat]]
 */
export const getBoundsFromCenter = (center, radiusInKm, padding = 0.15) => {
  const [lng, lat] = center;
  const kmInDegLat = 1 / 110.574;
  const kmInDegLng = 1 / (111.32 * Math.cos((lat * Math.PI) / 180));

  const offsetLng = radiusInKm * kmInDegLng * (1 + padding);
  const offsetLat = radiusInKm * kmInDegLat * (1 + padding);

  return [
    [lng - offsetLng, lat - offsetLat],
    [lng + offsetLng, lat + offsetLat],
  ];
};

/**
 * Calculates the bounding box for a set of coordinates.
 *
 * @param {number[][]} coords - Array of [longitude, latitude] coordinates
 * @param {number} [padding=0.1] - Padding to add to the bounds
 * @returns {number[][]} Bounding box coordinates [[minLon, minLat], [maxLon, maxLat]]
 */
export const getBoundsFromCoords = (coords, padding = 0.1) => {
  if (!coords || coords.length === 0) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  coords.forEach(([lng, lat]) => {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  });

  const lngDiff = maxLng - minLng;
  const latDiff = maxLat - minLat;

  return [
    [minLng - lngDiff * padding, minLat - latDiff * padding],
    [maxLng + lngDiff * padding, maxLat + latDiff * padding],
  ];
};

/**
 * How many of the map's filters are hiding pins right now.
 *
 * What the folded panel on a phone shows on its heading, for the reason `FilterButton` gives: a
 * filter left on behind a closed panel otherwise explains an emptier map with nothing on screen to
 * say so. The filters live in the address bar and survive the trip to a listing and back, so the
 * panel folding shut on the way back is exactly when this matters.
 *
 * Counted is what `filterListings` and the job selection actually apply, and nothing else. The
 * distance ring recolours pins rather than hiding them, so it is not a filter in this sense. A
 * commute value the parser rejects hides nothing and does not count, and the price range is one
 * filter whichever of its two ends is set.
 *
 * @param {Object} filters
 * @param {string|null} filters.jobId
 * @param {string|null} filters.commute - The `commute` URL value, e.g. `transit:30`.
 * @param {number|null} filters.priceMin - The `priceMin` URL value, null when absent.
 * @param {number|null} filters.priceMax - The `priceMax` URL value, null when absent.
 * @returns {number}
 */
export const countActiveMapFilters = ({ jobId, commute, priceMin, priceMax }) => {
  const bounded = (value) => Number.isFinite(value) && value > 0;
  const active = [jobId != null, parseCommuteFilter(commute) != null, bounded(priceMin) || bounded(priceMax)];
  return active.filter(Boolean).length;
};

/**
 * Whether a listing is reachable within the map's commute ceiling.
 *
 * The same question the listings overview asks the server, answered from the travel times the map
 * already has: a ceiling in one mode, and when the value names an address, from that address only.
 * A listing that has not been routed yet has nothing to answer with and fails, as it does there.
 *
 * @param {Array<Object>|null|undefined} travelTimes - The listing's stored travel times, one per
 *   address, each carrying its `label` and a `{minutes}` per mode.
 * @param {string|null|undefined} commute - The `commute` URL value, e.g. `transit:30:Work`.
 * @returns {boolean} `true` without a usable ceiling, which hides nothing.
 */
export const withinCommute = (travelTimes, commute) => {
  const parsed = parseCommuteFilter(commute);
  if (parsed == null) {
    return true;
  }
  return (Array.isArray(travelTimes) ? travelTimes : []).some(
    (entry) =>
      (parsed.label == null || entry?.label === parsed.label) &&
      entry?.[parsed.mode]?.minutes != null &&
      entry[parsed.mode].minutes <= parsed.maxMinutes,
  );
};
