# Vendored third-party code — phase_based (phase-based video motion magnification)

Purpose: the A-ring imaging side's second baseline (plan P3 "相位型运动放大")
is NOT self-implemented — it uses an existing open-source implementation of
the Wadhwa et al. (2013) phase-based video motion magnification method, per
the step-0 survey recommendation ("直接采用领域标准实现并对拍 MSSP 2024 综述
所列方法"). The vendored files are unmodified copies of the upstream
repository.

- Upstream: https://github.com/itberrios/phase_based
- Pinned commit: `1771e78c263c6422a316c939f842d0cb7d047b17` (2026-05-05)
- Upstream author: Isaac Berrios (2024)
- License: MIT (see `LICENSE` in this directory; copyright notice retained)
- Method: Wadhwa et al., "Phase-Based Video Motion Processing" (ACM TOG 2013),
  via the MIT MATLAB reference implementation; this repo is a PyTorch port.

Files and pinned SHA-256 (exact bytes as fetched 2026-12-15):

| file | sha256 |
|---|---|
| `LICENSE` | `786354449fe1ba421e344329e9968009cd6a1793e7627bd5b2d8a9d114b8657b` |
| `README.md` | `7065f712700ab102447c9e1c60ff1d6490216e6835c60e86bb4c8a39d85631ef` |
| `motion_magnification.py` | `99fa0ccdded89420bd917b94b9c2413d63fbcf874b67f94f2448509641cdb24d` |
| `phase_based_processing.py` | `d047b479d1da523db8b36b8d9972fa161ebf199c286fda030aa15be40ea82fca` |
| `phase_utils.py` | `e41205c9bbe5aa6ed170b5edb537af55d6cb186812f7dd4bb428a0c738e167b0` |
| `pyramid_utils.py` | `5af2b6c8c588ae2268d16a9ba201848a11e6c989e606c17aa7e5dc8c4910d8e5` |
| `steerable_pyramid.py` | `a0791d80236f303e4ce29c51e244a9fc1c577c597dc8aa1d1edaab24251b7135` |

Note: the upstream notebooks (large .ipynb demos) are not vendored; only the
library modules needed by the wrapper are kept.

## How this repo invokes it

`tools/phase-magnify.py` is a thin I/O wrapper (ours) that reads a raw float32
frame stack written by the A-ring runner, calls the vendored
`SteerablePyramid` + `PhaseBased.process_single_channel`, and writes the
magnified frame stack back. The wrapper does not implement phase processing.

Python dependencies used for the frozen A-ring report run (versions on the
run machine 2026-12-15): Python 3.13, torch 2.11.0 (CPU), numpy 2.4.6,
opencv 4.13.0, scipy 1.17.1, Pillow 12.2.0.

Important detail verified against the vendored code: with `attenuate=False`
the reconstructed motion amplitude is `(1 + alpha)` times the input motion
(the wrapper passes `--attenuate False`; the scorecard divides by `1 + alpha`).
With `attenuate=True` the magnitude is reset to the reference phase and the
gain is `alpha` instead; the wrapper documents both but the A-ring baseline
uses the `attenuate=False` linear path.

License compliance: the MIT licence text and copyright notice are kept in
`LICENSE`; this file records the exact upstream commit and hashes so any
third party can re-fetch the same bytes.
