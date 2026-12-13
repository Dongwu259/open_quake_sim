(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GeoGeom = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // v7.2.1 B1 boot batch (2026-12-13): the four Turf functions the app uses
  // — bbox, centroid, point and booleanPointInPolygon — in about a hundred
  // lines. The full bundle (turf.min.js, 151 KB on the wire / 590 KB decoded)
  // was loaded for these four and was the only page script building code with
  // new Function(). The semantics are those of Turf 6.5.0 for the inputs the
  // app passes: tests/geo-geom.test.js compares coordinate by coordinate
  // against the installed package, on every feature of the shipped boundary
  // sets and on the boundary branches.


  /** Every coordinate of a GeoJSON object in Turf's coordEach order: a FeatureCollection feature by feature, a Feature's geometry, a bare geometry, a GeometryCollection geometry by geometry; with excludeWrap the rings of a Polygon / MultiPolygon stop before their closing coordinate. */
  function coordEach(geojson, callback, excludeWrap) {
    if (geojson == null) return;
    var type = geojson.type;
    var features = type === 'FeatureCollection' ? geojson.features : [geojson];
    for (var i = 0; i < features.length; i++) {
      var g = type === 'FeatureCollection' ? features[i].geometry : (type === 'Feature' ? geojson.geometry : geojson);
      var geometries = g && g.type === 'GeometryCollection' ? g.geometries : [g];
      for (var j = 0; j < geometries.length; j++) {
        var geometry = geometries[j];
        if (geometry == null) continue;
        var coords = geometry.coordinates, t = geometry.type;
        var shrink = excludeWrap && (t === 'Polygon' || t === 'MultiPolygon') ? 1 : 0;
        if (t === 'Point') { callback(coords); continue; }
        if (t === 'MultiPoint' || t === 'LineString') { for (var k = 0; k < coords.length; k++) callback(coords[k]); continue; }
        if (t === 'Polygon' || t === 'MultiLineString') { ringEach(coords, shrink, callback); continue; }
        if (t === 'MultiPolygon') for (var p = 0; p < coords.length; p++) ringEach(coords[p], shrink, callback);
      }
    }
  }
  function ringEach(rings, shrink, callback) {
    for (var j = 0; j < rings.length; j++) for (var k = 0; k < rings[j].length - shrink; k++) callback(rings[j][k]);
  }

  /** [minX, minY, maxX, maxY] of every coordinate. */
  function bbox(geojson) {
    var result = [Infinity, Infinity, -Infinity, -Infinity];
    coordEach(geojson, function (coord) {
      if (result[0] > coord[0]) result[0] = coord[0];
      if (result[1] > coord[1]) result[1] = coord[1];
      if (result[2] < coord[0]) result[2] = coord[0];
      if (result[3] < coord[1]) result[3] = coord[1];
    });
    return result;
  }

  function point(coords, properties) {
    return { type: 'Feature', properties: properties || {}, geometry: { type: 'Point', coordinates: coords } };
  }

  /** The mean of the coordinates (ring closures excluded) as a point feature. */
  function centroid(geojson, options) {
    var xSum = 0, ySum = 0, len = 0;
    coordEach(geojson, function (coord) { xSum += coord[0]; ySum += coord[1]; len++; }, true);
    return point([xSum / len, ySum / len], options && options.properties);
  }

  // even-odd rule; a point on a boundary counts as inside unless ignoreBoundary is set
  function inRing(pt, ring, ignoreBoundary) {
    var isInside = false;
    if (ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring = ring.slice(0, ring.length - 1);
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      var onBoundary = pt[1] * (xi - xj) + yi * (xj - pt[0]) + yj * (pt[0] - xi) === 0 &&
        (xi - pt[0]) * (xj - pt[0]) <= 0 && (yi - pt[1]) * (yj - pt[1]) <= 0;
      if (onBoundary) return !ignoreBoundary;
      if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) isInside = !isInside;
    }
    return isInside;
  }

  /** Is the point inside the polygon or multi-polygon (not in a hole; on a boundary = inside)? The point may be a point feature or a bare coordinate pair; the polygon a feature or a bare geometry. */
  function booleanPointInPolygon(p, polygon, options) {
    if (!p) throw new Error('point is required');
    if (!polygon) throw new Error('polygon is required');
    options = options || {};
    var pt = Array.isArray(p) ? p : (p.geometry ? p.geometry.coordinates : p.coordinates);
    var geometry = polygon.geometry ? polygon.geometry : polygon;
    if (polygon.bbox && !(polygon.bbox[0] <= pt[0] && polygon.bbox[1] <= pt[1] && polygon.bbox[2] >= pt[0] && polygon.bbox[3] >= pt[1])) return false;
    var polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    for (var i = 0; i < polys.length; i++) {
      if (!inRing(pt, polys[i][0], options.ignoreBoundary)) continue;
      var inHole = false;
      for (var k = 1; k < polys[i].length && !inHole; k++) if (inRing(pt, polys[i][k], !options.ignoreBoundary)) inHole = true;
      if (!inHole) return true;
    }
    return false;
  }

  return { coordEach: coordEach, bbox: bbox, point: point, centroid: centroid, booleanPointInPolygon: booleanPointInPolygon };
});
