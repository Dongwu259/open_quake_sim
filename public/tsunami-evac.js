// ================================================================
//  Earthquake Simulator Pro v7.2.1 — tsunami evacuation-time analysis
//
//  Translates the simulator's per-forecast-area first-wave ETA into the
//  evacuation distance available under Japan's national planning guideline:
//
//      避難可能距離 ＝ （歩行速度） × （津波到達時間 － 避難開始時間）
//      reachable distance = walking speed x (arrival time - start time)
//
//  SOURCE (verbatim, pinned — printed pages 24-26 = PDF pages 13-15):
//    総務省消防庁「市町村における津波避難計画策定指針」第2章 ２．３．２ 避難困難地域の検討
//    https://www.fdma.go.jp/singi_kento/kento/2026/09/01/items/kento106_01_2syou2.pdf
//    sha256 924d7ba7a27a4b4d65e93e6d8e50cd37744378c274c5fa8c57101c964e49a48d
//    (733,884 bytes, 54 pages, PDF created 2026-09-01, retrieved 2026-12-05)
//    (1) 歩行速度は1.0ｍ／秒（老人自由歩行速度、群集歩行速度、地理不案内者歩行速度等）
//        を目安とするが、歩行困難者、身体障がい者、乳幼児、重病人等についてはさらに
//        歩行速度が低下する（0.5ｍ／秒）
//    (2) 避難できる限界の距離は最長でも500ｍ程度を目安とする
//    (3) 地域の実情に応じて、地震発生後２～５分後に避難開始できるものと想定する
//    worked example — arrival 10 min, 1.0 m/s, start 2 min -> 480 m ("約500ｍ");
//        start 5 min -> 300 m ("約300ｍ")
//    令和7年3月 南海トラフ巨大地震の被害想定: 昼間は発災後５分後、深夜でも発災後10分で
//        避難開始 / 避難速度は夜間は昼間の80％
//    東日本大震災時の津波避難実態調査: 平均避難速度 0.62 m/s (全体);
//        「津波が来ると思った」人の平均避難開始時間は地震後18分
//
//  PROFILES freeze the guideline's own numbers; nothing here is fitted:
//    day      1.0 m/s, start 5 min  — guideline (1) pace; the 5-min end of
//                                     the (3) 2-5 min range = the 令和7年3月
//                                     daytime planning assumption
//    night    0.8 m/s, start 10 min — 80 % of the daytime pace, 10-min start
//    slow     0.5 m/s, start 5 min  — (1) 歩行困難者等 pace; SAME start
//                                     assumption as daytime (the guideline
//                                     gives no separate start for this group)
//    observed 0.62 m/s, start 18 min — survey-average pace with the start
//                                     time of the "thought a tsunami would
//                                     come" subgroup (a stated mixture)
//  LIMIT_M = 500 is the guideline's own ceiling on evacuable distance, used
//  only as the display flag: a reachable distance below it means even that
//  ceiling cannot be covered before the first wave.
//
//  HONEST LIMITS: arrival times are the simulator's first-wave estimate at
//  the area's coastline check points (not an inundation simulation as the
//  guideline prescribes); the analysis says nothing about the actual distance
//  to safe ground (the terrain grid cannot resolve it); reachable distances
//  are straight walking budgets, no terrain, congestion or debris.
//
//  UMD: browser global TsunamiEvac / node require for tests.
// ================================================================
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TsunamiEvac = factory();
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  var SOURCE = {
    title: '市町村における津波避難計画策定指針 第2章 2.3.2 避難困難地域の検討 (総務省消防庁)',
    url: 'https://www.fdma.go.jp/singi_kento/kento/2026/09/01/items/kento106_01_2syou2.pdf',
    sha256: '924d7ba7a27a4b4d65e93e6d8e50cd37744378c274c5fa8c57101c964e49a48d',
    bytes: 733884,
    pages: 54,
    printedPages: '24-26 (PDF pages 13-15)',
    retrieved: '2026-12-05'
  };

  var LIMIT_M = 500;            // guideline (2): 避難できる限界の距離は最長でも500ｍ程度
  var WALK_STANDARD = 1.0;      // guideline (1), m/s
  var WALK_SLOW = 0.5;          // guideline (1), 歩行困難者等, m/s
  var WALK_OBSERVED = 0.62;     // 東日本大震災時の津波避難実態調査 平均避難速度, m/s
  var NIGHT_FACTOR = 0.8;       // 令和7年3月想定: 夜間は昼間の80％
  var START_DAY_MIN = 5;        // guideline (3) 2-5 min upper end / 令和7年3月昼間 5 分後
  var START_NIGHT_MIN = 10;     // 令和7年3月深夜 10 分後
  var START_OBSERVED_MIN = 18;  // 「津波が来ると思った」人の平均避難開始時間

  var PROFILES = [
    { id: 'day', walkMps: WALK_STANDARD, startMin: START_DAY_MIN },
    { id: 'night', walkMps: WALK_STANDARD * NIGHT_FACTOR, startMin: START_NIGHT_MIN },
    { id: 'slow', walkMps: WALK_SLOW, startMin: START_DAY_MIN },
    { id: 'observed', walkMps: WALK_OBSERVED, startMin: START_OBSERVED_MIN }
  ];

  /** Guideline formula. Walking budget in metres from the origin: walking
   *  speed x (arrival - start). Arrival at or before the start -> 0. */
  function reachDistance(walkMps, arrivalFromOriginSec, startMin) {
    if (!(walkMps > 0) || !(arrivalFromOriginSec > startMin * 60)) return 0;
    return walkMps * (arrivalFromOriginSec - startMin * 60);
  }

  /** Per-area evacuation budgets for every profile.
   *  arrivalFromOriginSec = first-wave arrival measured from the origin (s);
   *  null/undefined/non-finite/negative -> null (unknown arrival: honest
   *  absent — Number(null) would silently read as a 0 s arrival). */
  function analyzeArea(arrivalFromOriginSec) {
    if (typeof arrivalFromOriginSec !== 'number' || !isFinite(arrivalFromOriginSec) || arrivalFromOriginSec < 0) return null;
    var t = arrivalFromOriginSec;
    var out = { arrivalSec: t, profiles: [] };
    for (var i = 0; i < PROFILES.length; i++) {
      var p = PROFILES[i];
      var reachM = reachDistance(p.walkMps, t, p.startMin);
      out.profiles.push({ id: p.id, walkMps: p.walkMps, startMin: p.startMin,
        reachM: reachM, belowLimit: reachM < LIMIT_M });
    }
    return out;
  }

  /** Enrich ETA rows ({name, level, lead}) with evacuation budgets and a
   *  summary. Rows without a usable lead keep evac = null and are not counted. */
  function analyze(rows) {
    var out = [], n = 0, minLeadSec = null;
    var below = {};
    for (var r = 0; r < (rows || []).length; r++) {
      var row = rows[r];
      var evac = analyzeArea(row && row.lead);
      if (evac) {
        n++;
        if (minLeadSec === null || evac.arrivalSec < minLeadSec) minLeadSec = evac.arrivalSec;
        for (var p = 0; p < evac.profiles.length; p++) {
          if (evac.profiles[p].belowLimit) below[evac.profiles[p].id] = (below[evac.profiles[p].id] || 0) + 1;
        }
      }
      out.push(Object.assign({}, row, { evac: evac }));
    }
    for (var i = 0; i < PROFILES.length; i++) {
      if (!below[PROFILES[i].id]) below[PROFILES[i].id] = 0;
    }
    return {
      rows: out,
      summary: { n: n, belowLimit: below, limitM: LIMIT_M, minLeadSec: minLeadSec }
    };
  }

  /** m:ss clock for the arrival column (unknown -> honest dash). */
  function formatClock(sec) {
    if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) return '—';
    var s = Math.round(sec);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /** Distance cell text: guideline-styled rounding (nearest 10 m). */
  function formatMetres(reachM) {
    if (!(reachM > 0)) return '0 m';
    return Math.round(reachM / 10) * 10 + ' m';
  }

  return {
    SOURCE: SOURCE,
    LIMIT_M: LIMIT_M,
    PROFILES: PROFILES,
    reachDistance: reachDistance,
    analyzeArea: analyzeArea,
    analyze: analyze,
    formatClock: formatClock,
    formatMetres: formatMetres
  };
}));
