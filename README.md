# SIH 26170 (ISRO): AI-Driven Anomaly Detection in Component Burn-In & Screening

Lot-relative outlier detection (Module A), early 168h drift forecasting from 0h/24h readings
(Module B), FN-weighted decisions, per-part explanations and a QA inspector workflow, served by a
FastAPI backend (PostgreSQL) with a React (Vite) UI.

**Performance numbers are not quoted here.** They are generated from data by
`python -m evaluation.run` into [SIH26170_EVALUATION_REPORT.md](SIH26170_EVALUATION_REPORT.md)
(held-out lots, with the TRAIN / held-out gap shown side by side) and served live by
`GET /api/v1/metrics/benchmark`. `tests/test_evaluation_report.py` fails if the committed report
does not match a fresh run.

---

## Quick start

```bash
docker compose up -d burnin_postgres       # PostgreSQL on :5433
pip install -r requirements-dev.txt        # pinned; Python 3.11
python scripts/bootstrap.py --no-server    # migrate, seed 40 lots x 100 parts (seed 42), run screening
cd frontend && npm ci && cd ..
make dev                                   # API http://localhost:8000/docs, UI http://localhost:8080
```

Full containerised stack, from a clean checkout: `docker compose up --build` (UI :8080, API :8000).
Startup order: postgres → `burnin_init` (migrations, seeding, out-of-fold screening; exits 0) →
backend → frontend. The model artifact lives on the `burnin_model_artifacts` volume.
After updating an existing install to a new model version, re-screen the stored lots once:
`docker compose exec burnin_backend python ml_engine/run_screening.py` (about 3 minutes).

**Showing it to someone?** [docs/DEMO.md](docs/DEMO.md) is a five-minute script with the questions people ask.
**Trying it on real parts?** [docs/PILOT.md](docs/PILOT.md) says what data is needed and what would count as success.

Checks against the running stack:

```bash
scripts/smoke_test.sh                       # health, ingest, predictions/explanations/decisions,
                                            # 30 uA-in-10 uA injection, 24h perturbation, restart persistence
cd frontend && npx playwright install chromium # once
cd frontend && node scripts/screenshots.mjs # all 9 screens -> reports/screenshots/*.png; fails on
                                            # error banners, console errors, failed requests, stale values
```

| Command | What it does |
|---|---|
| `make test` | Python tests (on an isolated `burn_in_test_db`; the dev DB is guarded) |
| `cd frontend && npm test` | Frontend tests (Vitest) |
| `make lint` | ruff + ESLint |
| `make eval` | Held-out evaluation, regenerates the report |
| `python -m evaluation.module_b_study` | Nested lot-grouped CV model selection for Module B |
| `python -m evaluation.module_a_dev_study` | Module A decision-statistic selection on development seeds |
| `python ml_engine/run_screening.py [--fn-cost 20 --fp-cost 1 --report-train]` | Screen all labelled lots out-of-fold, persist predictions, save the model artifact |
| `python scripts/inspectors.py add ISRO-412 --name "A. Rao"` | Add an inspector (asks for a PIN); also `list`, `set-pin`, `set-role`, `disable`, `enable`. The first account turns sign-in on and is a lead; add `--role LEAD` for more leads |
| `python scripts/watch_folder.py FOLDER` | Upload the CSV files a test system writes into a folder: `LOT-7.csv` is a new lot, `LOT-7_168h.csv` its later readings |
| `python ml_engine/run_screening.py --learn-from-decisions` | Retrain with the uploaded lots that were accepted or rejected added to the training data |
| `python -m evaluation.score --predictions p.csv --truth t.csv` | Score predictions against separately held ground truth |
| `python -m app.artifacts save --train-file F` / `load models/latest.pkl [--install]` | Portable model bundle (.pkl; checksum, restricted unpickling, self-test). Bundles live in `models/` (host bind mount, survives `docker compose down -v`); API `POST /api/v1/model/export`, `POST /model/import`, `GET /model/artifacts`; reference bundle `examples/artifacts/reference.pkl` |

`.github/workflows/ci.yml` runs the linters, the frontend tests and build, and the Python tests on every push.

---

## How it works

**Data.** Each part has leakage current (µA), IDDQ (mA) and propagation delay (ns) at 0h, 24h, 96h
and 168h of burn-in (`burn_in_readings`); each lot stores its test conditions (temperature, monitored
parameter, unit, static limit; defaulted values are flagged "assumed"). Two seeded generators:
`physics` (default, `data_engine/physics_generator.py`: log-normal lots, Arrhenius temperature
dependence, power-law drift, heteroscedastic noise, latent parts with clear/partial/no 24h signal,
40 lots) and `legacy` (`data_engine/generator.py`, `--generator legacy`). The evaluation report runs a
pinned protocol for each and lists them side by side. CSV ingest (`POST /api/v1/ingest`; large files go to `POST /api/v1/ingest/stream`
as a raw text/csv body) stores unlabelled production lots. The reader (`data_engine/tabular.py`,
shared with judge mode):
- accepts wide, long and tidy layouts and any common delimiter;
- matches headers case-insensitively and fuzzily (`Iddq_0h`, `I_0`, `T0`, `leakage (nA) @ 24 h`);
- converts nA/uA/mA and ps/ns/us to canonical units. A converted or implausible unit must be confirmed in the UI;
- lists every issue with its file line;
- parses row by row, so it is tested on 10k+ parts;
- splits a file that lists several lots: each lot is parsed (units, conditions, medians, duplicate IDs), stored and
  screened on its own, all or none. Lots keep their names from the file; a lot number given with such a file becomes
  a prefix. Rows whose lot is unknown are rejected and listed. `examples/judge/test.csv` is a multi-lot file to try.

Missing cells are imputed with the lot median and flagged (never zero-filled), and parts missing a
0h/24h value are sent to REVIEW without a model score. `examples/ingest_messy.csv`
(`scripts/make_messy_ingest.py`) exercises all of these cases.

**Only 0h and 24h readings are model inputs.** `ml_engine/features.py` drops later intervals before
building features and raises if a 96h/168h-derived column reaches a feature matrix.

**Module A (lot-relative outliers).** Each part is compared with its own lot's median and MAD in two
ways: its level (the 0h/24h mean) and its early growth (`log(v24 / v0)`). The decision score is the sum
of the positive robust z-scores of both, over the three parameters. It was chosen on development seeds
(`evaluation/module_a_dev_study.py`), by ranking and by total cost, and checked on seeds not used for the
choice. Compared with the level alone it flags far fewer good parts but also misses more defects. The
total cost was lower on all nine of those seeds, and higher on the legacy generator. Mahalanobis (Ledoit-Wolf)
and Isolation Forest scores are reported as diagnostics.

**Module B (drift forecast).** LightGBM predicts `log(v168 / v24)` per parameter from 0h/24h
values and lot-relative features. The configuration was chosen by nested lot-grouped CV against
a linear-extrapolation baseline (`ml_engine/module_b_config.json`). Per-part 90% prediction
intervals come from conformalised quantile regression calibrated on inner out-of-fold residuals.
The **safety slope** is calculated per lot and per parameter: lot median of predicted drift rates +
k × lot spread. A part is flagged when its predicted rate exceeds it.

**Decisions.** flag = Module A ∪ Module B (plus datasheet rules: an observed breach, or a forecast
breach at 168h). Module A's threshold and Module B's k are chosen by minimising
`FN_COST × FN + FP_COST × FP` (default 20 : 1, configurable) on inner lot-grouped cross-validation
of the training lots, and are persisted with the model (`artifacts/`, `screening_runs`).

**Evaluation.** Lots are split with GroupKFold. Every persisted prediction is out-of-fold, i.e. made
by a model that never saw the part's lot. Metrics: recall, precision, F2, FN-weighted cost (with the
flag-all / flag-none reference costs), confusion matrix, 168h MAE/RMSE vs. linear baseline, interval
coverage, and catch rate per defect class.

**Explainability.** Per part: Module A's exact additive decomposition (level and 24 h change per
parameter, against the lot), Module B's TreeSHAP contributions (LightGBM `pred_contrib`), the safety-slope
derivation, the prediction interval and the static-limit status, rendered into a plain-language
justification (`ml_engine/explain.py`, `GET /api/v1/components/{id}/explain`).

**Judge mode** (UI: Proof → "Test it on your file", `/api/v1/judge/*`, `ml_engine/judge.py`):
1. Train on an uploaded file with 168h readings (`POST /judge/train`, background job). Labels are
   optional; if present they are used only to choose thresholds on out-of-fold predictions. Without
   labels, the labels-free rule LFR-1 (`evaluation/rules.py`: static limit, lot-relative drift or
   168h outlier at the fixed Iglewicz-Hoaglin cut-off 3.5) stands in. The UI shows "Trained on
   <file>, <n> parts, <k> lots", the data sha256 and a lot-grouped out-of-fold estimate. For a file
   with fewer than 3 lots the estimate uses a within-file split labelled "single-lot, less reliable".
   A file too small to train on is screened with the pretrained thresholds, and the UI says so
   (`evaluation/judge_small_lots.py` compares this with calibrating on the file).
2. Predict from 0h/24h (`POST /judge/predict`; 96h/168h are ignored). Download `preds.csv` with
   the columns Part_ID, Predicted_168h, PI_low, PI_high, Anomaly_score, Flag, Reason.
3. Score against a ground-truth file (`POST /judge/score`). The panel prints the command that reproduces it:
   `python -m evaluation.score --predictions preds.csv --truth truth.csv`.
Example files: `python scripts/make_judge_files.py` writes `examples/judge/{train,test,truth}.csv`.

**QA workflow.** The 24 h screen decides where to look first. It does not release parts:
1. *At 24 h* an inspector decides on the flagged parts, each with a written reason (`POST /api/v1/reviews/{id}/action`).
   Clearing a part the model rejects, or one that failed its 168 h check, takes two different inspectors.
2. *The rest stay in burn-in.* Their 168 h readings are added to the stored lot (`POST /api/v1/lots/{id}/readings`; a stored
   value is never overwritten) and judged by the fixed rule LFR-1, not by the model.
3. *The lot* is accepted, held or rejected (`POST /api/v1/lots/{id}/decision`). Accepting is refused while a flagged part is
   undecided, a signature or re-test is outstanding, a part has no measured 168 h readings or failed the check, or more than
   `LOT_PDA_PERCENT` of the parts were rejected. **The default of 5% is only a starting value; use the limit of your own
   procurement specification.** An accepted or rejected lot is closed until a lead puts it on hold.

A lot uploaded by mistake can be deleted as long as nobody has decided anything on it. The deletion stays in the audit log.

**Audit log.** Entries can only be added: the database refuses to change or delete them, and each one carries the hash of
the one before. `GET /api/v1/audit/verify` recomputes the chain, and the printed report shows its last hash. A database
administrator could still switch the protection off and rewrite the log, but its last hash would then differ from the
one on every report printed before.

**What it is worth** (Proof screen, `GET /api/v1/metrics/operating`). Computed from the held-out results: what happens to
100 parts from 24 h to release, what is caught if there is time to look only at the worst 5, 10, 20 or 30 parts per lot, and for which
cost ratios screening beats checking every part.

**Model health** (`GET /api/v1/metrics/health`) warns when new lots look unlike the training data, when the share of flagged
parts or the hits of the 90% range move, or when inspectors often overrule the model.

**Alerts.** With `ALERT_WEBHOOK_URL` set, a JSON message is posted when a new lot has parts to reject or parts fail their
168 h check.

**Inspector sign-in.** A fresh install is open: the ID is typed and marked as not checked. Once an
administrator adds the first inspector with `scripts/inspectors.py`, recording a decision, adding a lot,
training in judge mode and loading a model all need a badge and PIN; reading stays open unless `ACCESS_MODE=locked`. PINs are stored
as scrypt hashes and session tokens as SHA-256. Five wrong PINs lock the badge for a minute, and sessions end after
`SESSION_HOURS`. There are two roles: an inspector decides on parts and adds lots; a lead also decides on whole lots, deletes a
mistaken lot, trains and loads models. The report and its CSV show which decisions were made while signed in.

**Locked-down stack.** `docker-compose.secure.yml` serves the app and API over HTTPS on port 8443, requires a sign-in for
everything, and does not publish the database or API ports. It uses its own containers and volumes, so it can run beside the open stack:

```bash
sh scripts/make_dev_cert.sh                  # a self-signed certificate for a trial; use your own for real work
# set SECURE_POSTGRES_PASSWORD in .env first
docker compose -f docker-compose.yml -f docker-compose.secure.yml up --build -d --wait
docker exec -it burnin_secure_backend python scripts/inspectors.py add ISRO-412 --name "A. Rao"
```

---

## Layout

```
backend/        FastAPI app, SQLAlchemy models, Alembic migrations, services (ingest, screening, lot stats)
ml_engine/      features, Module A, Module B, safety slope, verdict engine, ScreeningModel, explainer, pipeline CLI
evaluation/     lot-grouped splits, cross-fitting, cost scoring, threshold selection, report + studies
data_engine/    seeded synthetic generator and DB seeder
frontend/       React + Vite UI (HttpApi to the backend; labelled offline demo mode)
reports/        committed evaluation / study results (JSON)
tests/          pytest suite (isolated test database)
```

## Known limitations

- **It has never seen real burn-in data, and no working inspector has tried it.** Every number comes from simulated parts.
  [docs/PILOT.md](docs/PILOT.md) describes the trial that would settle both.
- In the generator, `LATE_DRIFT` parts are indistinguishable from normal parts
  at 24h by construction, so no 0h/24h method can reliably catch them. Their held-out catch rate is
  reported separately in the evaluation report.
- A PASS at 24 h is not a release: about 1 passed part in 27 is defective on held-out lots. The 168 h check stops nearly all
  of them, but the rule that judges it suits the simulated drift well, so expect less from real parts.
- 20 : 1 is an assumption about cost, and it sits at the edge of the range where screening at 24 h pays off (see the Proof screen).
- Only leakage current, IDDQ and propagation delay are supported. More measurements need a schema change, a new model and
  data to train it on.
- Learning from decisions has a bias: inspectors look harder at flagged parts, so a defect that both the model and the 168 h
  check missed is learned as good.
- Precision is low at the default 20 : 1 cost: on held-out lots more than a third of the normal parts are flagged,
  about a fifth of the defects are missed, and the total cost is only moderately below flagging every part (all in the
  evaluation report). A lower false-alarm rate can be had only by missing more defects, and the other way round.
- The default dataset has 40 lots. The chosen thresholds, Module B's k in particular, still vary between folds
  (listed per fold in the report).
- Lots of fewer than 10 parts are screened, but with a warning: a median and MAD over so few parts say little.
- The default stack is meant for one machine or a demo: plain HTTP, open reading. Use `docker-compose.secure.yml` anywhere else.
  Encryption of the stored data is left to the host's disk.
- Module B forecasts for parts far outside the training range (e.g. extreme early drift) can
  overshoot. The conformal interval widens for such parts.
