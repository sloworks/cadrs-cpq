#!/usr/bin/env python3
"""Writes a sample table package in the format of docs/package-format.md.

Stands in for CADrs's pre-build command until it exists: plain boxes for the top,
frame and legs, one GLB and one BOM JSON per allowed combination.

    python3 tools/make-sample-package.py samples/table-basic   [--small]

--small builds only a few lengths and widths, for quick tests.
"""
import hashlib
import json
import os
import struct
import sys

TOPS = {  # id: (label en, label fi, RGBA, thickness mm)
    "oak": ("Oak", "Tammi", (0.72, 0.53, 0.32, 1.0), 30),
    "birch": ("Birch", "Koivu", (0.90, 0.80, 0.62, 1.0), 30),
    "glass": ("Glass", "Lasi", (0.70, 0.85, 0.90, 0.45), 12),
}
STEEL = (0.18, 0.18, 0.2, 1.0)
LEG = 60  # mm square


def box(x0, y0, z0, x1, y1, z1):
    """Positions, normals and indices of a box, in metres, glTF Y up."""
    s = 0.001
    x0, y0, z0, x1, y1, z1 = (v * s for v in (x0, y0, z0, x1, y1, z1))
    faces = [
        ((1, 0, 0), [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)]),
        ((-1, 0, 0), [(x0, y0, z1), (x0, y1, z1), (x0, y1, z0), (x0, y0, z0)]),
        ((0, 1, 0), [(x0, y1, z0), (x0, y1, z1), (x1, y1, z1), (x1, y1, z0)]),
        ((0, -1, 0), [(x0, y0, z1), (x0, y0, z0), (x1, y0, z0), (x1, y0, z1)]),
        ((0, 0, 1), [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]),
        ((0, 0, -1), [(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)]),
    ]
    pos, nor, idx = [], [], []
    for n, quad in faces:
        b = len(pos)
        pos += quad
        nor += [n] * 4
        idx += [b, b + 1, b + 2, b, b + 2, b + 3]
    return pos, nor, idx


def glb(groups):
    """groups: list of (name, rgba, [boxes]) -> GLB bytes, one mesh primitive per group."""
    binary = bytearray()
    accessors, views, meshes, nodes, materials = [], [], [], [], []

    def add_view(data, target):
        while len(binary) % 4:
            binary.append(0)
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data), "target": target})
        binary.extend(data)
        return len(views) - 1

    for name, rgba, boxes in groups:
        pos, nor, idx = [], [], []
        for b in boxes:
            p, n, i = box(*b)
            base = len(pos)
            pos += p
            nor += n
            idx += [base + k for k in i]
        pv = add_view(b"".join(struct.pack("<3f", *v) for v in pos), 34962)
        nv = add_view(b"".join(struct.pack("<3f", *v) for v in nor), 34962)
        iv = add_view(struct.pack("<%dH" % len(idx), *idx), 34963)
        lo = [min(v[k] for v in pos) for k in range(3)]
        hi = [max(v[k] for v in pos) for k in range(3)]
        accessors += [
            {"bufferView": pv, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": lo, "max": hi},
            {"bufferView": nv, "componentType": 5126, "count": len(nor), "type": "VEC3"},
            {"bufferView": iv, "componentType": 5123, "count": len(idx), "type": "SCALAR"},
        ]
        a = len(accessors) - 3
        mat = {"name": name, "pbrMetallicRoughness": {"baseColorFactor": list(rgba), "metallicFactor": 0.0, "roughnessFactor": 0.6}}
        if rgba[3] < 1:
            mat["alphaMode"] = "BLEND"
        materials.append(mat)
        meshes.append({"name": name, "primitives": [{"attributes": {"POSITION": a, "NORMAL": a + 1}, "indices": a + 2, "material": len(materials) - 1}]})
        nodes.append({"name": name, "mesh": len(meshes) - 1})

    while len(binary) % 4:
        binary.append(0)
    doc = {
        "asset": {"version": "2.0", "generator": "cadrs-cpq sample generator"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes, "meshes": meshes, "materials": materials,
        "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(binary)}],
    }
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(binary))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js
    out += struct.pack("<II", len(binary), 0x004E4942) + bytes(binary)
    return out


def build(length, width, height, top):
    label, _, rgba, t = TOPS[top]
    legs = 6 if length > 2000 else 4
    # Table centred on the origin, floor at y = 0, length along x, width along z.
    hx, hz = length / 2, width / 2
    inset = 40
    xs = [-hx + inset, hx - inset - LEG] + ([-LEG / 2] if legs == 6 else [])
    leg_boxes = []
    for x in xs:
        for z in (-hz + inset, hz - inset - LEG):
            leg_boxes.append((x, 0, z, x + LEG, height - t, z + LEG))
    apron = 80
    frame_boxes = [
        (-hx + inset, height - t - apron, -hz + inset, hx - inset, height - t, -hz + inset + 20),
        (-hx + inset, height - t - apron, hz - inset - 20, hx - inset, height - t, hz - inset),
    ]
    model = glb([
        ("top", rgba, [(-hx, height - t, -hz, hx, height, hz)]),
        ("legs", STEEL, leg_boxes),
        ("frame", STEEL, frame_boxes),
    ])
    area = round(length * width / 1e6, 4)
    bom = {
        "partNumber": f"TBL-{length}-{width}-{height}-{top.upper()}",
        "description": f"Table {length} × {width} × {height}, {label.lower()} top",
        "derived": {"legs": legs},
        "bom": [
            {"partNumber": f"TOP-{top.upper()}-{length}-{width}", "priceCode": f"TOP-{top.upper()}",
             "description": f"{label} top", "quantity": 1, "material": label, "areaM2": area},
            {"partNumber": f"LEG-{height - t}", "priceCode": "LEG", "description": "Leg", "quantity": legs, "material": "Steel"},
            {"partNumber": f"FRAME-{length}-{width}", "priceCode": "FRAME", "description": "Frame", "quantity": 1, "material": "Steel"},
        ],
    }
    return model, bom


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    out = sys.argv[1]
    small = "--small" in sys.argv
    lengths = [1200, 1800, 2200] if small else list(range(800, 2401, 100))
    widths = [800, 900] if small else list(range(600, 1201, 100))
    heights = [720, 740, 900]
    os.makedirs(os.path.join(out, "combinations"), exist_ok=True)

    files = []
    for L in lengths:
        for W in widths:
            for H in heights:
                for top in TOPS:
                    if top == "glass" and L > 1800:
                        continue  # the rule "Glass up to 1800"
                    key = f"{L}_{W}_{H}_{top}"
                    model, bom = build(L, W, H, top)
                    for name, data in ((f"combinations/{key}.glb", model),
                                       (f"combinations/{key}.json", json.dumps(bom, ensure_ascii=False, indent=1).encode())):
                        with open(os.path.join(out, name), "wb") as f:
                            f.write(data)
                        files.append({"path": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})

    lmin, lmax = min(lengths), max(lengths)
    wmin, wmax = min(widths), max(widths)
    manifest = {
        "format": "cadrs-cpq-package",
        "formatVersion": 0,
        "product": {"id": "table-basic", "version": "sample.1" if not small else "sample-small.1",
                    "name": {"en": "Table", "fi": "Pöytä"}, "cadrsDocument": "table.cadrs"},
        "inputs": [
            {"id": "length", "label": {"en": "Length", "fi": "Pituus"}, "type": "value", "kind": "length", "default": 1800,
             **({"allowed": lengths} if small else {"min": lmin, "max": lmax, "step": 100})},
            {"id": "width", "label": {"en": "Width", "fi": "Leveys"}, "type": "value", "kind": "length", "default": 900,
             **({"allowed": widths} if small else {"min": wmin, "max": wmax, "step": 100})},
            {"id": "height", "label": {"en": "Height", "fi": "Korkeus"}, "type": "value", "kind": "length", "default": 740, "allowed": heights},
            {"id": "top", "label": {"en": "Top", "fi": "Kansi"}, "type": "list", "default": "oak",
             "rows": [{"id": k, "label": {"en": v[0], "fi": v[1]}} for k, v in TOPS.items()]},
        ],
        "rules": [
            {"name": "Six legs", "when": {"input": "length", "op": ">", "value": 2000},
             "then": {"drive": "legs", "value": 6}},
            {"name": "Glass up to 1800", "when": {"input": "top", "op": "=", "value": "glass"},
             "then": {"restrict": "length", "max": 1800},
             "message": {"en": "Glass tops are made up to 1800 mm.", "fi": "Lasikansia tehdään 1800 mm asti."}},
        ],
        "bomColumns": ["partNumber", "description", "quantity", "material", "areaM2"],
        "combinations": {"keyInputs": ["length", "width", "height", "top"], "count": len(files) // 2},
        "files": files,
    }
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    total = sum(x["size"] for x in files)
    print(f"{len(files) // 2} combinations, {total / 1e6:.1f} MB in {out}")


if __name__ == "__main__":
    main()
