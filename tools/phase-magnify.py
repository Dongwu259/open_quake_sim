#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
tools/phase-magnify.py — thin I/O wrapper around the VENDORED open-source
phase-based video motion magnification implementation (Wadhwa et al. 2013
method; MIT-licensed PyTorch implementation by Isaac Berrios, pinned in
tools/vendor/phase_based/ — provenance and hashes in VENDOR.md).

This wrapper does NOT implement phase amplification: it only reads a raw
grayscale frame stack (float32 binary written by the JS A-ring runner),
calls the vendored SteerablePyramid + PhaseBased.process_single_channel,
and writes the magnified frame stack back to a raw float32 binary (same
units as the input, i.e. 8-bit gray levels in float32).

Usage:
  python -I tools/phase-magnify.py --in frames.bin --meta meta.json \
      --out magnified.bin --alpha 3 --lo 0.4 --hi 2.0 \
      [--sigma 2.0] [--attenuate True] [--device cpu] [--batch-size 2]

meta.json: {"nFrames": int, "height": int, "width": int, "fps": number}
The magnified motion amplitude is (1 + alpha) times the input motion
(alpha = phase magnification factor).
"""
import argparse
import json
import os
import sys
import time

sys.dont_write_bytecode = True  # do not drop __pycache__ into the vendored tree

import numpy as np
import torch


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--in', dest='in_path', required=True)
    ap.add_argument('--meta', dest='meta_path', required=True)
    ap.add_argument('--out', dest='out_path', required=True)
    ap.add_argument('--alpha', type=float, default=3.0)
    ap.add_argument('--lo', type=float, default=0.4)
    ap.add_argument('--hi', type=float, default=2.0)
    ap.add_argument('--sigma', type=float, default=2.0)
    ap.add_argument('--attenuate', type=lambda s: str(s).lower() == 'true', default=True)
    ap.add_argument('--device', default='cpu')
    ap.add_argument('--batch-size', type=int, default=2)
    args = ap.parse_args()

    here = os.path.dirname(os.path.abspath(__file__))
    vendor = os.path.join(here, 'vendor', 'phase_based')
    sys.path.insert(0, vendor)
    from steerable_pyramid import SteerablePyramid
    from phase_based_processing import PhaseBased
    from phase_utils import get_fft2_batch, bandpass_filter

    with open(args.meta_path, 'r', encoding='utf-8') as f:
        meta = json.load(f)
    n_frames = int(meta['nFrames'])
    height = int(meta['height'])
    width = int(meta['width'])
    fps = float(meta['fps'])
    frames = np.fromfile(args.in_path, dtype='<f4').reshape(n_frames, height, width)
    # input units are 8-bit gray levels in float32; process in [0,1]
    frames01 = np.clip(frames / 255.0, 0.0, 1.0).astype(np.float32)

    device = args.device
    if device == 'auto':
        device = 'cuda' if torch.cuda.is_available() else 'cpu'
    if device == 'cuda' and not torch.cuda.is_available():
        device = 'cpu'

    tic = time.time()
    transfer = bandpass_filter(args.lo, args.hi, fps, n_frames, device)
    max_depth = int(np.floor(np.log2(min(width, height))) - 2)
    if max_depth < 1:
        raise ValueError('frames too small for the steerable pyramid: need min(w,h) >= 8')
    csp = SteerablePyramid(depth=max_depth, orientations=8, filters_per_octave=2,
                           twidth=0.75, complex_pyr=True)
    filters, _crops = csp.get_filters(height, width, cropped=False)
    filters_tensor = torch.tensor(np.array(filters)).type(torch.float32).to(device)
    n_filters = filters_tensor.shape[0]
    batch = max(1, min(args.batch_size, n_filters - 2))
    # the level loop in the vendored code assumes batch divides the sub-band count
    while (n_filters - 2) % batch != 0 and batch > 1:
        batch -= 1

    frames_tensor = torch.tensor(frames01).type(torch.float32).to(device)
    video_dft = get_fft2_batch(frames_tensor).to(device)
    pb = PhaseBased(args.sigma, transfer, args.alpha, args.attenuate, 0, batch, device, 1e-6)
    result = pb.process_single_channel(frames_tensor, filters_tensor, video_dft)
    out = result.detach().cpu().numpy().astype(np.float32) * 255.0
    out.tofile(args.out_path)
    info = {
        'nFrames': n_frames, 'height': height, 'width': width, 'fps': fps,
        'alpha': args.alpha, 'freqLo': args.lo, 'freqHi': args.hi,
        'sigma': args.sigma, 'attenuate': bool(args.attenuate),
        'device': device, 'batchSize': batch, 'nFilters': int(n_filters),
        'elapsedS': round(time.time() - tic, 3),
        'vendor': 'itberrios/phase_based@1771e78c263c6422a316c939f842d0cb7d047b17',
    }
    print(json.dumps(info))


if __name__ == '__main__':
    main()
