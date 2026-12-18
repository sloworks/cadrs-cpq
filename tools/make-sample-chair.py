#!/usr/bin/env python3
"""Writes a sample upholstered chair package, like make-sample-package.py writes the table.

Sizes (seat width, seat height), upholstery (fabric or leather), colour and armrests, with
restrict rules for the colours each upholstery comes in. Seat and back carry "Area m²" for
per-m² pricing.

    python3 tools/make-sample-chair.py samples/chair.cadrs-product
    python3 tools/make-sample-chair.py samples/chair-basic
"""
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import zipfile

sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("table", os.path.join(os.path.dirname(os.path.abspath(__file__)), "make-sample-package.py"))
table = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(table)

WIDTHS = [440, 480, 520]
HEIGHTS = [420, 450, 480]
UPHOLSTERY = {  # id: (en, fi, colours it comes in)
    "fabric": ("Fabric", "Kangas", ["grey", "blue", "green", "black"]),
    "leather": ("Leather", "Nahka", ["black", "cognac"]),
}
COLOURS = {  # id: (en, fi, RGBA)
    "grey": ("Grey", "Harmaa", (0.55, 0.55, 0.57, 1.0)),
    "blue": ("Blue", "Sininen", (0.20, 0.30, 0.55, 1.0)),
    "green": ("Green", "Vihreä", (0.25, 0.42, 0.30, 1.0)),
    "black": ("Black", "Musta", (0.08, 0.08, 0.09, 1.0)),
    "cognac": ("Cognac", "Konjakki", (0.60, 0.32, 0.15, 1.0)),
}
OAK = (0.72, 0.53, 0.32, 1.0)
DEPTH = 460  # seat depth, mm
LEG = 40  # mm square
CUSHION = 60  # seat cushion thickness, mm
RAIL = 50  # seat frame rail height, mm
BACK = 420  # back height above the seat, mm
ARM = 220  # armrest height above the seat, mm


def build(width, height, upholstery, colour, arms):
    up_en = UPHOLSTERY[upholstery][0]
    col_en, _, rgba = COLOURS[colour]
    # Centred on the origin, floor at y = 0, width along x, depth along z (front is +z).
    hx, hz = width / 2, DEPTH / 2
    rail_top = height - CUSHION
    rail_bot = rail_top - RAIL
    front_legs = [(-hx, 0, hz - LEG, -hx + LEG, rail_top, hz), (hx - LEG, 0, hz - LEG, hx, rail_top, hz)]
    rear_legs = [(-hx, 0, -hz, -hx + LEG, height + BACK, -hz + LEG), (hx - LEG, 0, -hz, hx, height + BACK, -hz + LEG)]
    frame = [
        (-hx, rail_bot, -hz + LEG, -hx + 20, rail_top, hz - LEG), (hx - 20, rail_bot, -hz + LEG, hx, rail_top, hz - LEG),
        (-hx + LEG, rail_bot, hz - 20, hx - LEG, rail_top, hz), (-hx + LEG, rail_bot, -hz, hx - LEG, rail_top, -hz + 20),
    ]
    seat = (-hx + 5, rail_top, -hz + LEG, hx - 5, height, hz - 5)
    back = (-hx + LEG, height + 60, -hz + 5, hx - LEG, height + BACK - 20, -hz + LEG + 35)
    groups = [
        ("seat", f"Seat, {up_en.lower()} {col_en.lower()}", rgba, [seat]),
        ("back", f"Back, {up_en.lower()} {col_en.lower()}", rgba, [back]),
        ("leg-1", "Front leg 1", OAK, [front_legs[0]]), ("leg-2", "Front leg 2", OAK, [front_legs[1]]),
        ("leg-3", "Rear leg 1", OAK, [rear_legs[0]]), ("leg-4", "Rear leg 2", OAK, [rear_legs[1]]),
        ("frame", "Seat frame", OAK, frame),
    ]
    if arms:
        for i, x in enumerate((-hx - 50, hx)):
            post = (x + 15, height, hz - 80, x + 35, height + ARM, hz - 60)
            pad = (x, height + ARM, -hz, x + 50, height + ARM + 30, hz - 50)
            groups.append((f"arm-{i + 1}", f"Armrest {i + 1}", OAK, [post, pad]))
    model = table.glb(groups)

    seat_area = round(width * DEPTH / 1e6, 4)
    back_area = round((width - 2 * LEG) * (BACK - 80) / 1e6, 4)
    cover = f"{upholstery.upper()}-{colour.upper()}"
    seat_code = f"SEAT-{upholstery.upper()}"
    back_code = f"BACK-{upholstery.upper()}"
    cols = ["Part number", "Description", "Material"]

    def row(qty, parts, *cells):
        return {"quantity": qty, "cells": dict(zip(cols, cells)), "parts": parts}

    mat = f"{up_en}, {col_en.lower()}"
    arm_tag = "-A" if arms else ""
    rows = [
        row(1, ["seat"], f"SEAT-{width}-{cover}", "Seat cushion", mat),
        row(1, ["back"], f"BACK-{width}-{cover}", "Back cushion", mat),
        row(2, ["leg-1", "leg-2"], f"LEG-F-{rail_top}", "Front leg", "Oak"),
        row(2, ["leg-3", "leg-4"], f"LEG-R-{height + BACK}", "Rear leg", "Oak"),
        row(1, ["frame"], f"FRAME-{width}", "Seat frame", "Oak"),
    ]
    parts = {
        "seat": {"name": "Seat cushion", "partNumber": f"SEAT-{width}-{cover}", "material": mat,
                 "properties": {"Price code for CPQ": seat_code, "Area m²": seat_area, "Colour": col_en}},
        "back": {"name": "Back cushion", "partNumber": f"BACK-{width}-{cover}", "material": mat,
                 "properties": {"Price code for CPQ": back_code, "Area m²": back_area, "Colour": col_en}},
        **{pid: {"name": f"Front leg {i + 1}", "partNumber": f"LEG-F-{rail_top}", "material": "Oak",
                 "properties": {"Price code for CPQ": "LEG-CHAIR", "Profile": f"{LEG} × {LEG} mm"}} for i, pid in enumerate(["leg-1", "leg-2"])},
        **{pid: {"name": f"Rear leg {i + 1}", "partNumber": f"LEG-R-{height + BACK}", "material": "Oak",
                 "properties": {"Price code for CPQ": "LEG-CHAIR", "Profile": f"{LEG} × {LEG} mm"}} for i, pid in enumerate(["leg-3", "leg-4"])},
        "frame": {"name": "Seat frame", "partNumber": f"FRAME-{width}", "material": "Oak",
                  "properties": {"Price code for CPQ": "FRAME-CHAIR"}},
    }
    if arms:
        rows.append(row(2, ["arm-1", "arm-2"], "ARM-OAK", "Armrest", "Oak"))
        for i in range(2):
            parts[f"arm-{i + 1}"] = {"name": f"Armrest {i + 1}", "partNumber": "ARM-OAK", "material": "Oak",
                                     "properties": {"Price code for CPQ": "ARMREST"}}
    bom = {
        "properties": {"Part number": f"CHR-{width}-{height}-{cover}{arm_tag}",
                       "Description": f"Chair {width} × {height}, {up_en.lower()} {col_en.lower()}" + (", armrests" if arms else "")},
        "derived": {},
        "columns": ["Quantity"] + cols,
        "rows": rows,
        "parts": parts,
    }
    return model, bom


def label(en, fi):
    return {"en": en, "fi": fi}


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    target = sys.argv[1]
    zipped = target.endswith(".cadrs-product")
    out = tempfile.mkdtemp() if zipped else target
    combinations = []
    size = 0
    for W in WIDTHS:
        for H in HEIGHTS:
            for up, (_, _, colours) in UPHOLSTERY.items():
                for col in COLOURS:
                    if col not in colours:
                        continue  # the rules "Leather colours" and "Fabric colours"
                    for arms in (False, True):
                        key = f"{W}_{H}_{up}_{col}_{int(arms)}"
                        model, bom = build(W, H, up, col, arms)
                        folder = os.path.join(out, "combinations", key)
                        os.makedirs(folder, exist_ok=True)
                        for name, data in (("model.glb", model),
                                           ("bom.json", json.dumps(bom, ensure_ascii=False, indent=1).encode())):
                            with open(os.path.join(folder, name), "wb") as f:
                                f.write(data)
                            size += len(data)
                        combinations.append({"key": key, "values": {"seatWidth": W, "seatHeight": H, "upholstery": up,
                                                                    "colour": col, "armrests": arms}})

    product = {
        "format": "cadrs-product",
        "version": 1,
        "name": "Chair",
        "label": label("Chair", "Tuoli"),
        "generator": "make-sample-chair.py",
        "document": {"id": "sample-document", "name": "Chairs"},
        "studio": {"id": "chair-basic", "name": "Chair"},
        "inputs": [
            {"id": "seatWidth", "name": "SeatWidth", "label": label("Seat width", "Istuimen leveys"), "type": "value", "unit": "mm",
             "default": 480, "limits": {"min": None, "max": None, "allowed": WIDTHS}},
            {"id": "seatHeight", "name": "SeatHeight", "label": label("Seat height", "Istuinkorkeus"), "type": "value", "unit": "mm",
             "default": 450, "limits": {"min": None, "max": None, "allowed": HEIGHTS}},
            {"id": "upholstery", "name": "Upholstery", "label": label("Upholstery", "Verhoilu"), "type": "list", "default": "fabric",
             "options": [{"id": k, "name": v[0], "label": label(v[0], v[1])} for k, v in UPHOLSTERY.items()]},
            {"id": "colour", "name": "Colour", "label": label("Colour", "Väri"), "type": "list", "default": "grey",
             "options": [{"id": k, "name": v[0], "label": label(v[0], v[1])} for k, v in COLOURS.items()]},
            {"id": "armrests", "name": "Armrests", "label": label("Armrests", "Käsinojat"), "type": "checkbox", "default": False},
        ],
        "rules": [
            {"name": "Leather colours", "when": {"input": "upholstery", "op": "=", "value": "leather"},
             "then": {"restrict": "colour", "allowed": UPHOLSTERY["leather"][2]},
             "message": label("Leather comes in black and cognac.", "Nahkaa on mustana ja konjakinvärisenä.")},
            {"name": "Fabric colours", "when": {"input": "upholstery", "op": "=", "value": "fabric"},
             "then": {"restrict": "colour", "allowed": UPHOLSTERY["fabric"][2]},
             "message": label("Fabric comes in grey, blue, green and black.", "Kangasta on harmaana, sinisenä, vihreänä ja mustana.")},
        ],
        "combinations": combinations,
        "namedViews": [
            {"name": "Front", "camera": {"position": [0, 0.7, 1.6], "target": [0, 0.45, 0]}},
            {"name": "Frame only", "camera": {"position": [1.2, 1.0, 1.4], "target": [0, 0.4, 0]}, "hidden": ["seat", "back"]},
            {"name": "Exploded", "camera": {"position": [1.6, 1.2, 1.8], "target": [0, 0.45, 0]}, "explode": 1},
        ],
        "drawings": [{"name": "Chair", "file": "drawings/chair.pdf"}],
    }
    os.makedirs(os.path.join(out, "drawings"), exist_ok=True)
    with open(os.path.join(out, "drawings", "chair.pdf"), "wb") as f:
        f.write(table.drawing_pdf("Chair"))
    with open(os.path.join(out, "product.json"), "w", encoding="utf-8") as f:
        json.dump(product, f, ensure_ascii=False, indent=1)
    if zipped:
        os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
            for folder, _, names in os.walk(out):
                for n in names:
                    full = os.path.join(folder, n)
                    z.write(full, os.path.relpath(full, out).replace(os.sep, "/"))
        shutil.rmtree(out)
        out = target
    print(f"{len(combinations)} combinations, {size / 1e6:.1f} MB in {out}")


if __name__ == "__main__":
    main()
