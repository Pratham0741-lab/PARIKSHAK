# Pilot on real parts

PARIKSHAK has only seen simulated data. This one-page plan would show whether it works on real parts, without risk to
any of them: **the normal screening goes on unchanged, and the tool only runs beside it.**

## What we need from the test house

| | Minimum | Better |
|---|---|---|
| Finished lots of one part type | 10 lots | 20 lots or more |
| Defective parts among them (final decision, or failed at 168 h) | 30 | 100 |
| Readings per part | leakage current, IDDQ and propagation delay at 0, 24 and 168 h | also 96 h |
| Per lot | burn-in temperature, units, datasheet limits | also the number of parts rejected and why |

A CSV export is enough; the reader accepts most layouts and units. Part numbers and names can be replaced by codes first.
Everything runs on one computer without an internet connection, so no data has to leave the site.

## Step 1: old lots (about a week)

1. Split the lots, not the parts: train on the older ones, keep the newer ones back.
2. On **Proof → Test it on your file**, train on the older lots, predict the newer ones from 0 h and 24 h only, and score.
3. Write down the pass marks below **before** scoring. Score once.

## Step 2: new lots, side by side (about two months)

1. `scripts/watch_folder.py` picks up the 24 h and 168 h files. Nobody acts on the result.
2. Two or three inspectors work through the flagged parts as if it counted. Note the minutes per part and every place
   where they are unsure what the screen means.
3. At 168 h, compare with the normal decision.

## What counts as success

Agree on these with the quality lead before step 1. The values are suggestions.

| Question | Pass mark |
|---|---|
| Defects among the worst 10 parts of each 100-part lot at 24 h | at least half of all defects |
| Defects that pass both the 24 h screen and the 168 h check, but not the normal screening | none |
| Total cost with **your** cost of a missed defect | below the cost of checking every part by hand |
| Forecast at 168 h | the true value is inside the 90% range for 85 to 95% of parts |
| Inspectors | can say why a part was flagged without help, and would use it again |

If the first or the third fails, do not use the 24 h screen. The 168 h check, the lot decision and the audit log are
still usable without it.

## What to settle first

- What a missed defect costs compared with a needless check. The default of 20 to 1 is our guess.
- The share of rejected parts at which a lot fails (`LOT_PDA_PERCENT`). The default of 5% is a starting value.
- Who may decide on a whole lot (the lead role), and which decisions need two signatures.
- Whether other measurements decide on these parts. The tool reads three; more need new model work.
