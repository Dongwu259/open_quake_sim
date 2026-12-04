#!/usr/bin/env python3
"""extract-hazus-fragility.py — pin the Hazus 6.1 structural fragility tables.

The earthquake-consequence side of the v7.2.1 C3 loss pilot is the FEMA
Hazus 6.1 Earthquake Model Technical Manual (a US Government work, public
domain). This tool reads the manual's PDF with the layout-aware table finder
(PyMuPDF find_tables) — zero hand-copy — and writes
public/geojson/hazus-fragility.json with the source identity (URL, sha256,
byte size, Last-Modified, PDF metadata) and the page of every table:

  Table 5-8         building period Te, modal factor alpha2, overstrength ratios
  Table 5-17..5-22  structural fragility medians (spectral displacement,
                    inches) and lognormal betas for Slight/Moderate/Extensive/
                    Complete damage, per specific building type, for the six
                    seismic design levels SC VC HC MC LC PC
  Table 11-2        structural repair cost ratios (% of building replacement
                    cost) per occupancy class and damage state

Internal validation (the manual's own Eq. 5-4, Sd = drift ratio x alpha2 x
height, heights/modal heights taken from the tables themselves):
  * drift tables (5-19..5-22): every median must equal drift x modal height
    within the rounding of BOTH printed operands (drift is printed to 4
    decimals, so 0.5e-4 x modal, plus 0.03 in on the median)
  * Table 5-8 modal heights must equal alpha2 x height(ft) x 12 within 0.5 in
  * medians strictly increasing across damage states; betas in (0.3, 1.3)
Any violation aborts the write.

Usage:
  python tools/extract-hazus-fragility.py --pdf <path/to/manual.pdf> [--write]
The PDF is NOT committed; its identity is pinned below and verified by sha256.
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
DESIGN_LEVEL_NAMES = {
    "SC": "Severe-Code", "VC": "Very High-Code", "HC": "High-Code",
    "MC": "Moderate-Code", "LC": "Low-Code", "PC": "Pre-Code",
}
DAMAGE_STATES = ["slight", "moderate", "extensive", "complete"]
TABLE_BY_LEVEL = {"SC": "5-17", "VC": "5-18", "HC": "5-19", "MC": "5-20", "LC": "5-21", "PC": "5-22"}
LABEL_RE = re.compile(r"^(?:[A-Z]{1,2}\d[A-Z]?|URML|URMM|URMH|MH)\*?$")
OCC_RE = re.compile(r"^(?:RES|COM|IND|AGR|REL|GOV|EDU)\d{1,2}[A-F]?(?:-[A-F])?$")
NUM_RE = re.compile(r"^\d+(?:\.\d+)?\*?$")
# Manual inconsistencies caught by the Eq. 5-4 validation. The printed value is
# kept verbatim (never hand-corrected) and the row carries the note.
ERRATA = {
    ("HC", "MH", 3): "Table 5-19 prints a Complete-damage drift ratio of 0.00700 for MH, but the "
                     "printed median 8.40 in equals 0.0700 x 120 in modal height — taken for a manual "
                     "typo; both printed values are kept, the median is what the engine consumes.",
}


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


def cells_of(row):
    """Non-empty cell strings of a detected table row (merged columns leave gaps)."""
    return [(c or "").strip() for c in row if c and c.strip()]


def num(tok):
    """Numeric table cell; '-' (not applicable) -> None."""
    tok = tok.strip()
    if tok in ("-", "--", ""):
        return None
    return float(tok.replace(",", "").rstrip("*"))


def is_num(tok):
    tok = tok.strip()
    return tok in ("-", "--", "") or NUM_RE.match(tok.replace(",", "")) is not None


def table_pages(doc, caption, next_caption):
    """Pages (0-based indexes) holding a table: from its caption page up to and
    including the page the next caption starts on (a shared page)."""
    first = caption_page(doc, caption) - 1
    try:
        last = caption_page(doc, next_caption) - 1
    except SystemExit:
        last = first + 2
    return first, last


def iter_rows(doc, caption, next_caption):
    """Yield non-empty cell lists of every detected table row that lies between
    the caption and the next caption (position-filtered on shared pages)."""
    first, last = table_pages(doc, caption, next_caption)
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


def parse_building_period(doc):
    out = {}
    for c in iter_rows(doc, "Table 5-8 Code Building Capacity Parameters", "Table 5-9 Code Building"):
        if LABEL_RE.match(c[0]) and len(c) == 7 and all(is_num(x) for x in c[1:]):
            v = [num(x) for x in c[1:]]
            out[c[0].rstrip("*")] = {
                "heightFt": v[0], "periodSec": v[1], "alpha1": v[2], "alpha2": v[3],
                "overstrengthYield": v[4], "overstrengthUltimate": v[5],
            }
    return out


def parse_fragility(doc, level):
    tab = TABLE_BY_LEVEL[level]
    nxt = "%d-%d " % (int(tab.split("-")[0]), int(tab.split("-")[1]) + 1)
    rows = {}
    for c in iter_rows(doc, "Table " + tab + " Structural Fragility Curve Parameters", "Table " + nxt):
        if not LABEL_RE.match(c[0]) or not all(is_num(x) for x in c[1:]):
            continue
        # 11 cells (SC/VC: roof, modal, 4 x median+beta) or 15 (others: + 4 drift ratios)
        if len(c) == 11:
            v = [num(x) for x in c[1:]]
            drift = None
        elif len(c) == 15:
            v = [num(x) for x in c[1:]]
            drift = v[2:6]
            v = v[0:2] + v[6:14]
        else:
            continue
        rows[c[0].rstrip("*")] = {
            "roofHeightIn": v[0], "modalHeightIn": v[1], "driftRatio": drift,
            "medianIn": v[2:10:2], "beta": v[3:10:2],
            "notPermittedByCurrentCode": c[0].endswith("*"),
        }
    return rows


def parse_repair_ratios(doc):
    out = {}
    for c in iter_rows(doc, "Table 11-2 Structural Repair Cost Ratios", "Table 11-3 "):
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

    digest = sha256_of(args.pdf)
    size = os.path.getsize(args.pdf)
    if digest != SOURCE["sha256"] or size != SOURCE["bytes"]:
        raise SystemExit("source identity mismatch: sha256 %s (%d bytes) != pinned %s (%d bytes)"
                         % (digest, size, SOURCE["sha256"], SOURCE["bytes"]))
    doc = pymupdf.open(args.pdf)
    if doc.page_count != SOURCE["pages"]:
        raise SystemExit("page count mismatch")
    meta = doc.metadata or {}

    period = parse_building_period(doc)
    structural = {lv: parse_fragility(doc, lv) for lv in DESIGN_LEVELS}
    repair = parse_repair_ratios(doc)

    # ---- validation -------------------------------------------------------
    problems = []
    max_modal_dev = 0.0
    for name, p in period.items():
        if p["heightFt"] is None or p["alpha2"] is None:
            continue
        expect = p["alpha2"] * p["heightFt"] * 12.0
        for lv in DESIGN_LEVELS:
            row = structural[lv].get(name)
            if not row or row["modalHeightIn"] is None:
                continue
            dev = abs(row["modalHeightIn"] - expect)
            max_modal_dev = max(max_modal_dev, dev)
            if dev > 0.5:  # printed modal heights are whole inches
                problems.append("modal height %s/%s: %s vs alpha2*h*12=%.2f" % (lv, name, row["modalHeightIn"], expect))
    max_eq54_dev = 0.0  # deviation of every non-erratum median from drift x modal height
    errata = []
    n_eq54 = 0
    for lv in DESIGN_LEVELS:
        for name, row in structural[lv].items():
            med, beta = row["medianIn"], row["beta"]
            if any(m is None for m in med) or any(b is None for b in beta):
                problems.append("missing median/beta %s/%s" % (lv, name))
                continue
            if not (0 < med[0] < med[1] < med[2] < med[3]):
                problems.append("medians not increasing %s/%s %s" % (lv, name, med))
            if not all(0.3 < b < 1.3 for b in beta):
                problems.append("beta out of range %s/%s %s" % (lv, name, beta))
            if row["driftRatio"] and all(d is not None for d in row["driftRatio"]) and row["modalHeightIn"]:
                for k in range(4):
                    tol = 0.5e-4 * row["modalHeightIn"] + 0.03
                    dev = abs(med[k] - row["driftRatio"][k] * row["modalHeightIn"])
                    note = ERRATA.get((lv, name, k))
                    if note:
                        # documented manual inconsistency: kept verbatim, flagged, not "fixed"
                        row.setdefault("errata", []).append(note)
                        errata.append({"designLevel": lv, "type": name, "damageState": DAMAGE_STATES[k],
                                       "printedDrift": row["driftRatio"][k], "printedMedianIn": med[k], "devIn": round(dev, 4)})
                        n_eq54 += 1
                        continue
                    max_eq54_dev = max(max_eq54_dev, dev)
                    n_eq54 += 1
                    if dev > tol:
                        problems.append("Eq5-4 %s/%s %s: %.4f vs drift*modal %.4f (tol %.4f)"
                                        % (lv, name, DAMAGE_STATES[k], med[k], row["driftRatio"][k] * row["modalHeightIn"], tol))
    if len(period) < 36:
        problems.append("building period rows: %d < 36" % len(period))
    for lv in DESIGN_LEVELS:
        if len(structural[lv]) < 30:
            problems.append("%s rows: %d < 30" % (lv, len(structural[lv])))
    # Table 11-2 has 33 numbered classes with RES3A-F sharing one row -> 28 rows
    if "RES1" not in repair or "COM4" not in repair or len(repair) != 28:
        problems.append("repair ratio rows: %d (RES1/COM4 missing?) — Table 11-2 has 28 rows" % len(repair))
    if repair.get("RES1") != [0.5, 2.3, 11.7, 23.4]:
        problems.append("RES1 repair ratios unexpected: %s" % repair.get("RES1"))
    if problems:
        for p in problems[:40]:
            print("VALIDATION FAIL:", p)
        raise SystemExit("%d validation problems — nothing written" % len(problems))

    tables = {"buildingPeriod": "Table 5-8 (PDF page %d)" % caption_page(doc, "Table 5-8 Code Building Capacity Parameters"),
              "structuralRepairCostRatioPct": "Table 11-2 (PDF page %d)" % caption_page(doc, "Table 11-2 Structural Repair Cost Ratios")}
    for lv in DESIGN_LEVELS:
        tables["structural." + lv] = "Table %s (PDF page %d)" % (TABLE_BY_LEVEL[lv], caption_page(doc, "Table " + TABLE_BY_LEVEL[lv] + " Structural Fragility Curve Parameters"))
    out = {
        "schema": "quake-sim-hazus-fragility-v1",
        "provenance": {
            "source": SOURCE,
            "pdfMetadataTitle": meta.get("title"),
            "tables": tables,
            "damageStates": DAMAGE_STATES,
            "designLevels": DESIGN_LEVELS,
            "designLevelNames": DESIGN_LEVEL_NAMES,
            "medianUnit": "spectral displacement, inches (5% damped)",
            "extractor": "tools/extract-hazus-fragility.py (PyMuPDF find_tables layout parse, zero hand-copy)",
            "validation": {
                "eq54": "Sd_med = driftRatio x modalHeight (manual Eq. 5-4) — %d medians checked, %d documented errata, max |dev| of the rest %.4f in (within operand rounding)" % (n_eq54, len(errata), max_eq54_dev),
                "errata": errata,
                "modalHeight": "modal = alpha2 x height(ft) x 12 (Table 5-8) — max |dev| %.2f in" % max_modal_dev,
                "rowCounts": {"buildingPeriod": len(period), **{lv: len(structural[lv]) for lv in DESIGN_LEVELS}, "repairCostRatio": len(repair)},
            },
        },
        "buildingPeriod": period,
        "structural": structural,
        "structuralRepairCostRatioPct": repair,
    }
    text = json.dumps(out, ensure_ascii=False, indent=1)
    dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "geojson", "hazus-fragility.json")
    if args.write:
        with open(dest, "w", encoding="utf-8", newline="\n") as f:
            f.write(text + "\n")
        print("wrote", os.path.normpath(dest), len(text), "bytes")
    print(json.dumps(out["provenance"]["validation"], ensure_ascii=False))
    print("spot W1/HC", structural["HC"]["W1"], "| RES1", repair["RES1"], "| Te W1", period["W1"]["periodSec"])


if __name__ == "__main__":
    main()
