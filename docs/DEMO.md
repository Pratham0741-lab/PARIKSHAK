# Five-minute demo for the judges

Every number to say aloud is on the screen. Read it from there, so that it is always the current one.

## Before you start

```bash
docker compose up --build -d --wait     # first start: a few minutes (seeds 40 lots, trains, screens them)
scripts/smoke_test.sh                   # must end with SMOKE TEST PASSED
```

Open http://localhost:8080 at full width. Everything runs on this machine, so no internet is needed during the demo.
The smoke test adds two lots named `SMOKE-…`. Pick a `LOT-P42-…` lot at the top before you begin.

If you want to show signed decisions, add an inspector first (you choose the PIN):

```bash
docker compose exec burnin_backend python scripts/inspectors.py add ISRO-412 --name "Your Name"
```

From then on, recording a decision or adding a lot asks for the badge and PIN. The first inspector is a lead, who may also
decide on whole lots. With no account, the ID is typed and not checked.

## The story

| Time | Screen | Do | Say |
|---|---|---|---|
| 0:00 | **Lot** | Point at the picture of the lot | "Burn-in takes 168 hours. After 24 we already know which parts to look at first. Every dot is a part, and the red ones look wrong for this lot." |
| 0:45 | **Part** | Click a hot part | "It passes the datasheet limit. The datasheet alone would pass it. We compare it with its own lot, and forecast where it will be at 168 hours." |
| 1:30 | **Part** | Press **Show what really happened** | "The model never saw these two readings. The forecast range was fixed before we looked." |
| 2:00 | **Part** | Open **Show the maths** | "Every flag can be traced: how far from the lot, how fast it moves, which readings drove the forecast." |
| 2:30 | **Review** | Press **Decide**, choose, write a reason | "The model proposes, the inspector decides. The reason goes to the audit log, under a badge that was checked." |
| 3:15 | **Proof** | Show the held-out result | "These are lots the model never trained on. A missed defect costs 20 false alarms, and the thresholds minimise that cost." |
| 3:40 | **Report** | Point at what still blocks the lot | "Nothing ships on a 24-hour guess. The lot can only be accepted when every flag is decided and every part has passed its 168-hour check." |
| 4:00 | **Proof → Test it on your file** | Train on `examples/judge/train.csv`, predict `test.csv`, score with `truth.csv` | "Give us your own file. It says itself when a file is too small to learn from." |

## Questions they will ask

**Why do you flag good parts?** One missed defect costs as much as 20 needless re-tests. Change the cost on the Proof
screen and the picture changes with it. At 1 : 1 the model would flag far fewer parts and miss far more.

**Is every red part really bad?** No. On our test lots about one rejected part in three is truly defective, against one in ten
of all parts. Red means "look here first". The inspector decides.

**What can it not catch?** At 24 hours, parts that start drifting later. Their first two readings look like any other
part's, so no method that sees only 0 h and 24 h can find them. That is why passed parts stay in burn-in and are checked
again at 168 hours before the lot can be accepted.

**So what do you save?** The time spent finding suspects. The worst parts are pulled out six days early, and an inspector
short of time starts with the worst ten. Proof shows how many defects that finds. It does not shorten burn-in for the
parts that pass.

**Is 20 to 1 the right cost?** It is our assumption. Proof shows for which costs screening is worth it and for which it is
cheaper to check every part.

**Can someone change the record afterwards?** Not through the app, and the database refuses it. Every entry carries the hash
of the one before, and the printed report shows the last one.

**Is the data real?** No. It is synthetic, from a seeded physics-based generator (Arrhenius temperature dependence,
power-law drift, measurement noise). Judge mode exists so that you can try real data.

**Did you tune on the test data?** No. Lots are split, never parts. Each part is scored by a model that never saw its lot.
Design choices were made on other random seeds (`evaluation/module_a_dev_study.py`). A test fails if the published
report differs from a fresh run.

**Why not one big neural network?** An inspector has to sign the decision. Each score here splits exactly into the readings
that caused it.

## If something goes wrong

| Problem | Do |
|---|---|
| The page says there is no connection | `docker compose ps`, then `docker compose up -d --wait` |
| Docker does not start at all | Status menu (top right) → **Data source** → offline demo. It is labelled as a demo and is not the trained model |
| A judge's file has odd headers or units | Upload it anyway. The reader lists what it understood and asks before it converts units |
| You want a clean start | `docker compose down -v`, then `docker compose up -d --wait`. This deletes all lots and decisions, but keeps `models/` |
