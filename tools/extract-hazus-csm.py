#!/usr/bin/env python3
"""extract-hazus-csm.py — pin the Hazus 6.1 tables of the capacity-spectrum method.

Companion of tools/extract-hazus-fragility.py (same pinned PDF, same zero
hand-copy rule). It reads the FEMA Hazus 6.1 Earthquake Model Technical Manual
(US Government work, public domain) with the layout-aware table finder
(PyMuPDF find_tables) and writes public/geojson/hazus-csm.json:

  Table 5-10..5-15  building capacity curves — yield point (Dy, Ay) and
                    ultimate point (Du, Au) per specific building type and
                    seismic design level SC VC HC MC LC PC
  Table 5-42        degradation factor k by building type, design level and
                    earthquake duration (Short / Moderate / Long)
  Table 5-23        drift ratios defining nonstructural drift-sensitive damage
  Table 5-24..5-27  nonstructural drift-sensitive fragility medians (spectral
                    displacement, inches) and betas; 5-24 serves SC, VC and HC
  Table 5-28        peak floor accelerations (g) defining acceleration-sensitive
                    nonstructural damage, per design level
  Table 5-29..5-34  nonstructural acceleration-sensitive fragility medians
                    (spectral acceleration, g) and betas
  Table 11-3/11-4   acceleration- and drift-sensitive nonstructural repair
                    cost ratios (% of building replacement cost)
  Table 11-2        structural repair cost ratios — re-read here ONLY to check
                    the manual's "Complete columns sum to 100" rule against
                    the three tables; the shipped copy stays in
                    hazus-fragility.json (the two must be identical)

Internal validation uses only the manual's own statements. Any violation
aborts the write:
  * capacity: Dy < Du, Ay <= Au; the elastic branch reproduces the period of
    Table 5-8 (Sd = 9.8 Sa T^2, Eq. 5-15; Te read from hazus-fragility.json)
    within the rounding of the printed operands
  * Table 5-6: SC = 2.0 x HC and VC = 1.5 x HC on all four capacity ordinates
    (types not permitted by current code are not scaled)
  * Table 5-42: 36 rows, every k in [0, 1]
  * drift-sensitive medians: drift ratio x height x alpha2 (Section 5.4.2.3)
    and identical across design levels
  * acceleration-sensitive medians: the Table 5-28 value of the design level,
    except MH (Moderate-Code values scaled per Table 5-6) and types not
    permitted by current code (Low-Code values, printed with an asterisk)
  * Complete columns of Tables 11-2 + 11-3 + 11-4 sum to 100 per occupancy

Usage:
  python tools/extract-hazus-csm.py --pdf <path/to/manual.pdf> [--write]
The PDF is NOT committed; its identity is pinned and verified by sha256.
"""
import argparse
import hashlib
import json
import os
import re
import sys

SOURCE = {
    "title": "Hazus 6.1 Earthquake Model Technical Manual",
    "publisher": "Federal Emergency Management Agency (FEMA)",
    "url": "https://www.fema.gov/sites/default/files/documents/fema_hazus-earthquake-model-technical-manual-6-1.pdf",
    "sha256": "59b7e55aac842e0c1b8185ef76f58172496e50f52b615af613c359a10f095754",
    "bytes": 13742737,
    "lastModified": "Fri, 27 Sep 2024 17:48:00 GMT",
    "pdfCreated": "2024-07-11",
    "pdfModified": "2024-09-11",
    "pages": 477,
    "retrieved": "2026-12-05",
    "retrieval": "real-browser ranged navigations (the origin's edge answers curl with 403); bytes equal Content-Length",
    "license": "US Government work (FEMA) — public domain",
}
DESIGN_LEVELS = ["SC", "VC", "HC", "MC", "LC", "PC"]
LEVEL_NAME_TO_KEY = {"Severe-Code": "SC", "Very High-Code": "VC", "High-Code": "HC",
                     "Moderate-Code": "MC", "Low-Code": "LC", "Pre-Code": "PC"}
DAMAGE_STATES = ["slight", "moderate", "extensive", "complete"]
DURATIONS = ["short", "moderate", "long"]
CAPTION_BY_LEVEL = {"SC": "Table 5-10 Code", "VC": "Table 5-11 Code", "HC": "Table 5-12 Code",
                    "MC": "Table 5-13 Code", "LC": "Table 5-14 Code", "PC": "Table 5-15 Building"}
AFTER_CAPACITY = "Table 5-16 Typical"
NSD_TABLE_BY_LEVEL = {"SC": "Table 5-24 Nonstructural Drift-Sensitive",  # serves SC, VC and HC
                      "MC": "Table 5-25 Nonstructural Drift-Sensitive",
                      "LC": "Table 5-26 Nonstructural Drift-Sensitive",
                      "PC": "Table 5-27 Nonstructural Drift-Sensitive"}
NSA_TABLE_BY_LEVEL = {"SC": "Table 5-29 Nonstructural Acceleration-Sensitive",
                      "VC": "Table 5-30 Nonstructural Acceleration-Sensitive",
                      "HC": "Table 5-31 Nonstructural Acceleration-Sensitive",
                      "MC": "Table 5-32 Nonstructural Acceleration-Sensitive",
                      "LC": "Table 5-33 Nonstructural Acceleration-Sensitive",
                      "PC": "Table 5-34 Nonstructural Acceleration-Sensitive"}
AFTER_NSA = "Table 5-35 Spectrum Shape"
# Table 5-6: capacity ordinates and acceleration-sensitive medians of the IBC-era
# design levels relative to High-Code
LEVEL_FACTOR = {"SC": 2.0, "VC": 1.5, "HC": 1.0, "MC": 1.0, "LC": 1.0, "PC": 1.0}
NSA_LEVEL_FACTOR = {"SC": 1.5, "VC": 1.3, "HC": 1.0, "MC": 1.0, "LC": 1.0, "PC": 1.0}
LABEL_RE = re.compile(r"^(?:[A-Z]{1,2}\d[A-Z]?|URML|URMM|MH)\*?$")
OCC_RE = re.compile(r"^(?:RES|COM|IND|AGR|REL|GOV|EDU)\d{1,2}[A-F]?(?:-[A-F])?$")
NUM_RE = re.compile(r"^\d+(?:\.\d+)?\*?$")


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def caption_page(doc, caption):
    """1-based page carrying a table caption at the start of a line (after the contents)."""
    for p in range(40, doc.page_count):
        if re.search(r"^" + re.escape(caption), doc[p].get_text(), re.M):
            return p + 1
    raise SystemExit("caption not found: " + caption)


def caption_y(doc, page_idx, caption):
    """y0 of the caption line on a page, or None when the caption is not on it."""
    hits = doc[page_idx].search_for(caption)
    return hits[0].y0 if hits else None


def squash(tok):
    """Cell text with line breaks and inner spaces removed ('0. 90' -> '0.90')."""
    return re.sub(r"\s+", "", (tok or "").strip())


def cells_of(row):
    """Non-empty cell strings of a detected table row (merged columns leave gaps)."""
    return [squash(c) for c in row if c and c.strip()]


def num(tok):
    """Numeric table cell; '-' (not applicable) -> None."""
    tok = squash(tok)
    if tok in ("-", "--", ""):
        return None
    return float(tok.rstrip("*"))


def is_num(tok):
    tok = squash(tok)
    return tok in ("-", "--", "") or NUM_RE.match(tok) is not None


def iter_rows(doc, caption, next_caption):
    """Yield non-empty cell lists of every detected table row that lies between
    the caption and the next caption (position-filtered on shared pages)."""
    first = caption_page(doc, caption) - 1
    try:
        last = caption_page(doc, next_caption) - 1
    except SystemExit:
        last = first + 2
    for p in range(first, last + 1):
        cap_y = caption_y(doc, p, caption)
        nxt_y = caption_y(doc, p, next_caption)
        for t in doc[p].find_tables().tables:
            top, bottom = t.bbox[1], t.bbox[3]
            if cap_y is not None and bottom < cap_y:
                continue  # belongs to the previous table on a shared page
            if nxt_y is not None and top > nxt_y:
                continue  # belongs to the next table on a shared page
            for row in t.extract():
                cells = cells_of(row)
                if cells:
                    yield cells


def parse_capacity(doc, level):
    out = {}
    following = DESIGN_LEVELS.index(level) + 1
    next_caption = CAPTION_BY_LEVEL[DESIGN_LEVELS[following]] if following < len(DESIGN_LEVELS) else AFTER_CAPACITY
    for c in iter_rows(doc, CAPTION_BY_LEVEL[level], next_caption):
        if LABEL_RE.match(c[0]) and len(c) == 5 and all(is_num(x) for x in c[1:]):
            v = [num(x) for x in c[1:]]
            out[c[0].rstrip("*")] = {
                "dyIn": v[0], "ayG": v[1], "duIn": v[2], "auG": v[3],
                "notPermittedByCurrentCode": c[0].endswith("*"),
            }
    return out


def parse_degradation(doc):
    out = {}
    for c in iter_rows(doc, "Table 5-42 Degradation Factor", "Table 5-43 "):
        if len(c) == 14 and c[0].isdigit() and LABEL_RE.match(c[1]) and all(is_num(x) for x in c[2:]):
            v = [num(x) for x in c[2:]]
            # columns: (SC/VC/HC) S M L | MC S M L | LC S M L | PC S M L
            high, mc, lc, pc = v[0:3], v[3:6], v[6:9], v[9:12]
            out[c[1]] = {"SC": high, "VC": high, "HC": high, "MC": mc, "LC": lc, "PC": pc}
    return out


def parse_mb_rows(doc, caption, next_caption):
    """Rows '<label> m b m b m b m b' of a fragility parameter table."""
    out = {}
    for c in iter_rows(doc, caption, next_caption):
        if LABEL_RE.match(c[0]) and len(c) == 9 and all(is_num(x) for x in c[1:]):
            v = [num(x) for x in c[1:]]
            out[c[0].rstrip("*")] = {
                "median": v[0:8:2], "beta": v[1:8:2],
                "notPermittedByCurrentCode": c[0].endswith("*"),
            }
    return out


def parse_drift_ratios(doc):
    for c in iter_rows(doc, "Table 5-23 Drift Ratios Used", NSD_TABLE_BY_LEVEL["SC"]):
        if len(c) == 4 and all(is_num(x) for x in c):
            return [num(x) for x in c]
    raise SystemExit("Table 5-23 row not found")


def parse_pfa(doc):
    out = {}
    by_squashed_name = {re.sub(r"\s+", "", k): v for k, v in LEVEL_NAME_TO_KEY.items()}
    for c in iter_rows(doc, "Table 5-28 Peak Floor Accelerations", NSA_TABLE_BY_LEVEL["SC"]):
        if c[0] in by_squashed_name and len(c) == 5 and all(is_num(x) for x in c[1:]):
            out[by_squashed_name[c[0]]] = [num(x) for x in c[1:]]
    return out


def parse_repair_ratios(doc, caption, next_caption):
    out = {}
    for c in iter_rows(doc, caption, next_caption):
        if len(c) >= 7 and OCC_RE.match(c[1]) and all(is_num(x) for x in c[3:7]):
            v = [num(x) for x in c[3:7]]
            if all(x is not None for x in v):
                out[c[1]] = v
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pdf", required=True)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    try:
        import pymupdf
    except ImportError:
        raise SystemExit("PyMuPDF (pymupdf) is required")

    here = os.path.dirname(os.path.abspath(__file__))
    frag_path = os.path.join(here, "..", "public", "geojson", "hazus-fragility.json")
    period = json.load(open(frag_path, encoding="utf-8"))["buildingPeriod"]

    digest = sha256_of(args.pdf)
    size = os.path.getsize(args.pdf)
    if digest != SOURCE["sha256"] or size != SOURCE["bytes"]:
        raise SystemExit("source identity mismatch: sha256 %s (%d bytes) != pinned %s (%d bytes)"
                         % (digest, size, SOURCE["sha256"], SOURCE["bytes"]))
    doc = pymupdf.open(args.pdf)
    if doc.page_count != SOURCE["pages"]:
        raise SystemExit("page count mismatch")
    meta = doc.metadata or {}

    capacity = {lv: parse_capacity(doc, lv) for lv in DESIGN_LEVELS}
    k = parse_degradation(doc)
    nsd_tables = [NSD_TABLE_BY_LEVEL["SC"]] + [NSD_TABLE_BY_LEVEL[lv] for lv in ("MC", "LC", "PC")]
    nsd = {}
    for i, cap in enumerate(nsd_tables):
        nxt = nsd_tables[i + 1] if i + 1 < len(nsd_tables) else "Table 5-28 Peak Floor Accelerations"
        nsd[cap] = parse_mb_rows(doc, cap, nxt)
    drift = parse_drift_ratios(doc)
    pfa = parse_pfa(doc)
    nsa_tables = [NSA_TABLE_BY_LEVEL[lv] for lv in DESIGN_LEVELS]
    nsa = {}
    for i, cap in enumerate(nsa_tables):
        nxt = nsa_tables[i + 1] if i + 1 < len(nsa_tables) else AFTER_NSA
        nsa[cap] = parse_mb_rows(doc, cap, nxt)
    rc_struct = parse_repair_ratios(doc, "Table 11-2 Structural Repair Cost Ratios", "Table 11-3 Acceleration-Sensitive")
    rc_accel = parse_repair_ratios(doc, "Table 11-3 Acceleration-Sensitive", "Table 11-4 Drift-Sensitive")
    rc_drift = parse_repair_ratios(doc, "Table 11-4 Drift-Sensitive", "Note that the values in the last column")

    # ---- validation -------------------------------------------------------
    problems = []
    for lv in DESIGN_LEVELS:
        if len(capacity[lv]) != 36:
            problems.append("capacity %s rows: %d != 36" % (lv, len(capacity[lv])))
        for name, row in capacity[lv].items():
            if not (0 < row["dyIn"] < row["duIn"]) or not (0 < row["ayG"] <= row["auG"]):
                problems.append("capacity order %s/%s %s" % (lv, name, row))
    # elastic branch reproduces the Table 5-8 period (Eq. 5-15 with g = 9.8)
    max_te = 0.0
    n_te = 0
    for lv in DESIGN_LEVELS:
        for name, row in capacity[lv].items():
            te = period[name]["periodSec"]
            te_curve = (row["dyIn"] / (9.8 * row["ayG"])) ** 0.5
            # operands printed to 3 decimals (0.0005 each), Te to 2 decimals (0.005)
            tol = te_curve * 0.5 * (0.0005 / row["dyIn"] + 0.0005 / row["ayG"]) + 0.0051
            dev = abs(te_curve - te)
            max_te = max(max_te, dev)
            n_te += 1
            if dev > tol:
                problems.append("period %s/%s: curve %.4f vs Table 5-8 %.2f (tol %.4f)" % (lv, name, te_curve, te, tol))
    # Table 5-6 scaling of the IBC-era capacity curves
    n_scale = 0
    max_scale_dev = 0.0
    for name, hc in capacity["HC"].items():
        for lv in ("SC", "VC"):
            row = capacity[lv].get(name)
            if not row:
                continue
            for key in ("dyIn", "ayG", "duIn", "auG"):
                if row["notPermittedByCurrentCode"]:
                    dev = abs(row[key] - hc[key])  # not permitted: printed unchanged
                else:
                    dev = abs(row[key] - LEVEL_FACTOR[lv] * hc[key])
                n_scale += 1
                max_scale_dev = max(max_scale_dev, dev)
                if dev > 0.0011 * max(1.0, LEVEL_FACTOR[lv]):
                    problems.append("Table 5-6 scaling %s/%s %s: %s vs %s x %s" % (lv, name, key, row[key], LEVEL_FACTOR[lv], hc[key]))
    if len(k) != 36 or any(len(v[lv]) != 3 or not all(0 <= x <= 1 for x in v[lv]) for v in k.values() for lv in DESIGN_LEVELS):
        problems.append("degradation factor rows/values: %d" % len(k))
    # drift-sensitive medians: drift ratio x height x alpha2, same for every level
    max_nsd_dev = 0.0
    n_nsd = 0
    for cap, rows in nsd.items():
        if len(rows) != 36:
            problems.append("drift-sensitive rows in %s: %d != 36" % (cap, len(rows)))
        for name, row in rows.items():
            expect = [d * period[name]["heightFt"] * 12.0 * period[name]["alpha2"] for d in drift]
            for i in range(4):
                dev = abs(row["median"][i] - expect[i])
                max_nsd_dev = max(max_nsd_dev, dev)
                n_nsd += 1
                if dev > 0.0051 + 0.5e-6 * period[name]["heightFt"] * 12.0 * period[name]["alpha2"]:
                    problems.append("drift-sensitive median %s/%s %s: %s vs drift*h*a2 %.4f" % (cap, name, DAMAGE_STATES[i], row["median"][i], expect[i]))
    base = nsd[NSD_TABLE_BY_LEVEL["SC"]]
    same_beta_rows = {}
    for cap, rows in nsd.items():
        if cap == NSD_TABLE_BY_LEVEL["SC"]:
            continue
        if any(row["median"] != base[name]["median"] for name, row in rows.items()):
            problems.append("drift-sensitive medians differ between levels in %s" % cap)
        # "betas are slightly different for each seismic design level" holds for the
        # stock types but not for every row: count, do not force
        same_beta_rows[cap.split(" ")[1]] = sorted(name for name, row in rows.items() if row["beta"] == base[name]["beta"])
        if len(same_beta_rows[cap.split(" ")[1]]) > 12:
            problems.append("drift-sensitive betas of %s are the Table 5-24 values for %d rows" % (cap, len(same_beta_rows[cap.split(" ")[1]])))
    # acceleration-sensitive medians follow Table 5-28
    n_nsa = 0
    for lv in DESIGN_LEVELS:
        rows = nsa[NSA_TABLE_BY_LEVEL[lv]]
        if len(rows) != 36:
            problems.append("acceleration-sensitive rows %s: %d != 36" % (lv, len(rows)))
        for name, row in rows.items():
            if name == "MH":
                expect = [x * NSA_LEVEL_FACTOR[lv] for x in pfa["MC"]]
            elif row["notPermittedByCurrentCode"]:
                expect = pfa["LC"]
            else:
                expect = pfa[lv]
            for i in range(4):
                n_nsa += 1
                if abs(row["median"][i] - expect[i]) > 0.00051 * max(1.0, NSA_LEVEL_FACTOR[lv]):
                    problems.append("acceleration-sensitive median %s/%s %s: %s vs %s" % (lv, name, DAMAGE_STATES[i], row["median"][i], expect[i]))
    if len(pfa) != 6:
        problems.append("Table 5-28 levels: %d" % len(pfa))
    for name, d in (("structural", rc_struct), ("acceleration", rc_accel), ("drift", rc_drift)):
        if len(d) != 28 or "RES1" not in d or "COM4" not in d:
            problems.append("repair cost rows (%s): %d" % (name, len(d)))
    shipped = json.load(open(frag_path, encoding="utf-8"))["structuralRepairCostRatioPct"]
    if rc_struct != shipped:
        problems.append("Table 11-2 re-read differs from hazus-fragility.json")
    max_sum_dev = 0.0
    for occ in rc_struct:
        if occ in rc_accel and occ in rc_drift:
            s = rc_struct[occ][3] + rc_accel[occ][3] + rc_drift[occ][3]
            max_sum_dev = max(max_sum_dev, abs(s - 100.0))
            if abs(s - 100.0) > 0.11:
                problems.append("Complete repair ratios %s sum to %.1f (manual: 100)" % (occ, s))
    if problems:
        for p in problems[:60]:
            print("VALIDATION FAIL:", p)
        raise SystemExit("%d validation problems — nothing written" % len(problems))

    tables = {("capacity." + lv): "Table %s (PDF page %d)" % (CAPTION_BY_LEVEL[lv].split(" ")[1], caption_page(doc, CAPTION_BY_LEVEL[lv])) for lv in DESIGN_LEVELS}
    tables["degradationK"] = "Table 5-42 (PDF page %d)" % caption_page(doc, "Table 5-42 Degradation Factor")
    tables["nonstructuralDrift.driftRatio"] = "Table 5-23 (PDF page %d)" % caption_page(doc, "Table 5-23 Drift Ratios Used")
    for cap, rows in nsd.items():
        tables["nonstructuralDrift." + cap.split(" ")[1]] = "%s (PDF page %d)" % (cap, caption_page(doc, cap))
    tables["nonstructuralAccel.pfaG"] = "Table 5-28 (PDF page %d)" % caption_page(doc, "Table 5-28 Peak Floor Accelerations")
    for cap in nsa:
        tables["nonstructuralAccel." + cap.split(" ")[1]] = "%s (PDF page %d)" % (cap, caption_page(doc, cap))
    tables["repairCostRatioPct.acceleration"] = "Table 11-3 (PDF page %d)" % caption_page(doc, "Table 11-3 Acceleration-Sensitive")
    tables["repairCostRatioPct.drift"] = "Table 11-4 (PDF page %d)" % caption_page(doc, "Table 11-4 Drift-Sensitive")

    def by_level(src, key):
        return {lv: src[NSD_TABLE_BY_LEVEL[lv] if key == "nsd" else NSA_TABLE_BY_LEVEL[lv]] for lv in DESIGN_LEVELS}

    out = {
        "schema": "quake-sim-hazus-csm-v1",
        "provenance": {
            "source": SOURCE,
            "pdfMetadataTitle": meta.get("title"),
            "tables": tables,
            "damageStates": DAMAGE_STATES,
            "designLevels": DESIGN_LEVELS,
            "durations": DURATIONS,
            "units": {
                "capacity": "spectral displacement inches / spectral acceleration g (ADRS)",
                "degradationK": "dimensionless factor on the hysteretic damping, Eq. 5-10",
                "nonstructuralDrift": "median spectral displacement, inches",
                "nonstructuralAccel": "median spectral acceleration, g",
                "repairCostRatioPct": "percent of building replacement cost",
            },
            "extractor": "tools/extract-hazus-csm.py (PyMuPDF find_tables layout parse, zero hand-copy)",
            "validation": {
                "period": "elastic branch Sd = 9.8 Sa T^2 (Eq. 5-15) reproduces the Table 5-8 period — %d capacity points, max |dev| %.4f s (within operand rounding)" % (n_te, max_te),
                "levelScaling": "Table 5-6 — SC = 2.0 x HC, VC = 1.5 x HC on Dy Ay Du Au (not-permitted types unchanged): %d ordinates, max |dev| %.4f" % (n_scale, max_scale_dev),
                "degradationK": "36 rows x 6 design levels x 3 durations, all in [0, 1]",
                "driftSensitiveMedian": "median = driftRatio x height x alpha2 (Section 5.4.2.3) — %d medians, max |dev| %.4f in; medians identical across design levels; betas differ per level except %s" % (
                    n_nsd, max_nsd_dev, "; ".join("%s: %s" % (lv, ",".join(r)) for lv, r in same_beta_rows.items())),
                "accelSensitiveMedian": "median = Table 5-28 value of the design level (MH: Moderate-Code x Table 5-6 factor; not-permitted types: Low-Code values) — %d medians exact within printing" % n_nsa,
                "completeRepairSum": "Tables 11-2 + 11-3 + 11-4 Complete column sums to 100 — max |dev| %.1f" % max_sum_dev,
                "structuralRepairCost": "Table 11-2 re-read here equals the shipped hazus-fragility.json copy",
                "rowCounts": {"capacity": {lv: len(capacity[lv]) for lv in DESIGN_LEVELS}, "degradationK": len(k),
                               "driftSensitive": {cap.split(" ")[1]: len(r) for cap, r in nsd.items()},
                               "accelSensitive": {cap.split(" ")[1]: len(r) for cap, r in nsa.items()},
                               "repairCost": {"structural": len(rc_struct), "acceleration": len(rc_accel), "drift": len(rc_drift)}},
            },
            "notes": [
                "Table 5-24 carries a footnote that the November 2023 Hazus 6.1 production release contained errors in Tables 5-24, 5-29 and 5-30; the values here are the corrected ones printed in this (September 2024) PDF.",
                "The manual gives no per-type values of the elastic damping BE of Eq. 5-10 (only a qualitative sentence); it is an explicit engine assumption, not a pinned table.",
                "The manual gives no equation for the yield-to-ultimate segment of the capacity curve; Figure 5-3 shows a smooth concave transition with a horizontal tangent at the ultimate point.",
            ],
        },
        "capacity": capacity,
        "degradationK": k,
        "nonstructuralDrift": {"driftRatio": drift, "SC": nsd[NSD_TABLE_BY_LEVEL["SC"]], "VC": nsd[NSD_TABLE_BY_LEVEL["SC"]], "HC": nsd[NSD_TABLE_BY_LEVEL["SC"]],
                               "MC": nsd[NSD_TABLE_BY_LEVEL["MC"]], "LC": nsd[NSD_TABLE_BY_LEVEL["LC"]], "PC": nsd[NSD_TABLE_BY_LEVEL["PC"]]},
        "nonstructuralAccel": dict({"pfaG": pfa}, **{lv: nsa[NSA_TABLE_BY_LEVEL[lv]] for lv in DESIGN_LEVELS}),
        "repairCostRatioPct": {"structural": rc_struct, "acceleration": rc_accel, "drift": rc_drift},
    }
    text = json.dumps(out, ensure_ascii=False, indent=1)
    dest = os.path.join(here, "..", "public", "geojson", "hazus-csm.json")
    if args.write:
        with open(dest, "w", encoding="utf-8", newline="\n") as f:
            f.write(text + "\n")
        print("wrote", os.path.normpath(dest), len(text), "bytes")
    print(json.dumps(out["provenance"]["validation"], ensure_ascii=False))
    print("spot W1/HC", capacity["HC"]["W1"], "| k W1", k["W1"], "| NSD W1 HC", out["nonstructuralDrift"]["HC"]["W1"], "| NSA W1 HC", nsa[NSA_TABLE_BY_LEVEL["HC"]]["W1"], "| RES1 accel", rc_accel["RES1"], "drift", rc_drift["RES1"])


if __name__ == "__main__":
    main()
