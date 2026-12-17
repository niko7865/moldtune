# MoldTune — Plastic Injection Molding Process Optimizer

An offline-ready web application for optimizing plastic injection molding processing conditions through **iterative press-side guidance** and **batch historical trial analysis**—without requiring formal Design of Experiments (DOE) matrices.

## Features

- **Iterative Press-Side Advisor**: Log ad-hoc trials one by one at the press and get actionable next-trial recommendations (`Single-Parameter Move` or `Multi-Parameter Optimal`) constrained by configurable step limits and parameter locks.
- **Batch Historical Analyzer**: Import past runs via CSV upload or direct Excel/Google Sheets copy-paste, view ranked parameter sensitivities, inspect 2D operating window heatmaps, and simulate adjustments in real time with the interactive **What-If Simulator**.
- **Hybrid Optimization Engine**: Combines injection molding directional physics & defect heuristics (for 1–3 early runs) with regularized Ridge regression (automatically upgrading to quadratic curvature via LOOCV when warranted) and smooth Derringer–Suich multi-target desirability.
- **Multi-Target & Defect Guardrails**: Optimize one or more numeric outputs (`Target ± Tolerance`, `Minimize`, `Maximize` with priority weights) while avoiding flagged defect boundaries (`Flash`, `Short Shot`, `Sink Marks`, `Warpage`, `Burn Marks`, `Jetting`, `Splay`, `Voids`).
- **Metric (SI) & US Customary Units**: Toggle live between `°C / bar / mm/s / mm / g` and `°F / psi / in/s / in / oz` (including offset-free delta conversions).
- **8 Built-In Resin Presets**: Pre-populated melt/mold temperature and hold pressure windows for `ABS`, `PP`, `HDPE`, `PC`, `PA66`, `POM`, `PBT`, and `TPE`.
- **Offline Portable & Printable**: Zero external runtime CDN dependencies, multi-job browser `localStorage` persistence, CSV/JSON export, a 1-page printable Process Setup Sheet, and a single-file self-contained HTML build (`npm run build:singlefile`).

## Getting Started

```bash
# Install dependencies
npm install

# Run local development server
npm run dev

# Run unit tests (Vitest)
npm run test

# Typecheck and build standard production bundle (dist/)
npm run build

# Build standalone offline single-file HTML bundle (dist-single/mold-optimizer.html)
npm run build:singlefile
```

## Pre-Loaded Sample Jobs

1. **ABS Enclosure Cover — Weight & Sink Tuning**: 3 early trials demonstrating press-side iterative tuning toward part weight `42.50 g ± 0.15 g` while clearing sink marks.
2. **PP Snap-Fit Cap — Bore ID & Weight Window**: 12 historical runs across two targets (`28.00 mm ± 0.04 mm` bore ID and `11.40 g ± 0.10 g` part weight) with `flash` and `short_shot` boundary runs.
