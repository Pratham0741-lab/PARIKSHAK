# PARIKSHAK Frontend
### Burn-in screening & anomaly review UI (React + Vite)

The UI is a client of the FastAPI backend. Statuses, Module A/B scores, learned thresholds, 168h
forecasts, conformal prediction intervals, per-part explanations (TreeSHAP + lot-relative z) and
held-out metrics all come from the backend (`src/data/api.ts`, `HttpApi`). The frontend contains no
ground-truth labels.

**Offline demo mode** (status menu at the top right → Data source, or `VITE_API_MODE=offline`) generates a seeded synthetic lot
and screens it with simple, documented client rules on 0h/24h readings (`src/data/offlineDemo.ts`).
It is labelled in the UI, is not the ML model, and provides no intervals, contributions or metrics.

---

## 1. Quickstart

```bash
cd frontend
npm ci
cp .env.example .env          # VITE_API_URL (default http://localhost:8000/api/v1), VITE_API_MODE
npm run dev -- --port 8080    # or from the repo root: make dev (backend + frontend)
```

```bash
npm test          # Vitest: API mapping, decision payloads, offline-demo guarantees (no labels, 0h/24h only)
npx tsc --noEmit  # type check
npm run lint      # ESLint
npm run build     # production build to dist/
```

The production image (`Dockerfile`) builds `dist/` and serves it with nginx; set `VITE_API_URL`
as a build argument.

---

## 2. Design

One screen says one thing: a sentence as the headline, one picture or table under it, and the detail folded away until
it is asked for (`More` in `src/components/ui/primitives.tsx`).

- **The heat scale** is the one decorative colour. It runs from the lot's normal level (cool) to the datasheet limit
  (hot), and is the same in the lot picture, the part chart and the small bars in the review table (`src/lib/heat.ts`).
- Any other colour means a verdict: green pass, amber review, red reject. The rest is ink on a cool white.
- **Type** is Archivo, bundled through npm, so the UI looks the same without an internet connection.
- Reasons are written in plain words, built only from the model's own outputs (`src/lib/plain.ts`).

Colours are CSS variables in `src/tokens.css`, exposed to Tailwind in `tailwind.config.js`. Motion stops when the
system asks for reduced motion.

---

## 3. Keyboard shortcuts

- `J` / `K`: next / previous part
- `A` / `R` / `X`: open the decision dialog as Accept / Review / Reject (a comment is always required)
- `/`: focus the search box
- `?`: list the shortcuts
- `Esc`: close a dialog

---

## 4. Data layer

Screens read everything through the `ParikshakApi` interface in `src/data/api.ts`. It has two implementations:

- `HttpApi`: the FastAPI backend (default). `mapPart`, `mapIngestResult` and similar functions turn responses into the
  types in `src/data/types.ts`.
- `OfflineDemoApi` (`src/data/offlineDemo.ts`): the labelled in-browser demo described above.

`src/data/judgeApi.ts` and `src/data/modelApi.ts` cover judge mode and the model report / model bundles. State lives
in one Zustand store, `src/store/useStore.ts`.

`src/data/auth.ts` handles inspector sign-in. `InspectorField` shows a typed ID while the server has no inspector
accounts, and a badge and PIN form once it has. When the server is locked (`ACCESS_MODE=locked`), the sign-in form replaces
every screen, and it returns when a session ends. The session token lives in the browser tab and ends with it.

---

## 5. Screens

| Route | Menu | What it shows |
|---|---|---|
| `/` | Lot | How many parts look wrong for the lot, every part as a dot on the heat scale, "Run burn-in" from 0 to 168 h |
| `/lot` | Lot | The lot in numbers: median and MAD per interval, outlier threshold what-if |
| `/part`, `/part/:id` | Lot | One part: readings, forecast and range, three checks, the maths behind them, the decision |
| `/review` | Review | The ten worst flagged parts first, the rest one click away, with bulk decisions and second signatures |
| `/trends` | All lots | Every lot side by side, which ones are out of line, table of lots |
| `/model` | Proof | Results on unseen lots: caught, missed and wrongly flagged parts; what happens from 24 h to release, how much review effort finds what, for which costs it pays off, whether the model still fits new lots |
| `/judge` | Proof | Judge mode: train on a file, predict another, score against the truth |
| `/ingest` | Add lot | CSV check, unit confirmation, storing and screening one or more lots |
| `/reports` | Report | What still blocks the lot, later readings, accept / hold / reject; printable report with the SHA-256 of its CSV export, audit log and its chain check |

The line at the bottom of every screen says where its data comes from and under which test conditions it was measured.
Older paths (`/lots`, `/outliers`, `/drift`, `/components`, `/decisions`) redirect to the matching screen.
`node scripts/screenshots.mjs` checks every screen against a fresh API read.
