"""
Module A: Dynamic Lot-Adaptive Outlier Detector for ISRO SIH26170.

Every part is scored relative to its OWN lot: per-lot Median/MAD normalisation of the
early (0h, 24h) readings, followed by a Ledoit-Wolf shrunk Mahalanobis distance and an
Isolation Forest fitted on lot-normalised training data. Only 0h and 24h readings are used,
so the detector can run at the 24h checkpoint and never sees 96h/168h values.

Decision score (module_a_score): the sum over parameters of the POSITIVE lot-relative robust
z-scores of two measured quantities, in lot-MAD units:
  * level:  the part's 0h/24h mean vs its lot's median;
  * growth: log(v24 / v0), the relative change in the first 24 hours, vs its lot's median growth.
Burn-in degradation raises all three parameters, so downward deviations are not counted. The statistic
was selected on development datasets that exclude the evaluation seed and then checked on fresh ones
(evaluation/module_a_dev_study.py, reports/module_a_dev_study_physics.json). Mahalanobis distance,
Isolation Forest score and the earlier blended composite are still reported as diagnostics and
used in explanations.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, Tuple

import numpy as np
import pandas as pd
from sklearn.covariance import LedoitWolf
from sklearn.ensemble import IsolationForest

from ml_engine.features import available_params

logger = logging.getLogger(__name__)

EARLY_INTERVALS: Tuple[int, int] = (0, 24)


class LotOutlierDetector:
    """
    Spatial lot-adaptive anomaly detector for early burn-in screening.
    Normalizes components relative to their specific manufacturing lot
    to decouple wafer process corner shifts (BENIGN_HIGH_LOT) from genuine defects.
    """

    # Cold-start default only (in lot-MAD units); the operational threshold is chosen by cost
    # minimisation on out-of-fold validation predictions (see evaluation/thresholds.py).
    DEFAULT_THRESHOLD: float = 4.0
    # Lot spread of the 24h log-growth is never taken below this (0.1 %, finer than any reading's resolution).
    GROWTH_MAD_FLOOR: float = 1e-3
    # Statistic of this instance. Class default = the score of models saved before growth was added, so that a
    # saved bundle keeps giving exactly the scores its thresholds were chosen for; __init__ turns growth on.
    use_growth_: bool = False
    PARAMETERS: Tuple[str, ...] = (
        "leakage_current_ua",
        "iddq_ma",
        "propagation_delay_ns",
    )

    def __init__(
        self,
        threshold: float = DEFAULT_THRESHOLD,
        isolation_forest_contamination: float = 0.10,
        random_state: int = 42,
    ) -> None:
        self.threshold = threshold
        self.isolation_forest_contamination = isolation_forest_contamination
        self.random_state = random_state
        self.use_growth_ = True

        self.covariance_estimator_: LedoitWolf | None = None
        self.isolation_forest_: IsolationForest | None = None
        self.iso_norm_params_: Dict[str, float] = {}
        self.params_: Tuple[str, ...] = self.PARAMETERS  # parameters present in the training data

    @staticmethod
    def _compute_mad(arr: np.ndarray) -> float:
        """Empirical Median Absolute Deviation (MAD), guarded against zero."""
        med = float(np.median(arr))
        mad = float(np.median(np.abs(arr - med)))
        return max(mad, 1e-5)

    def _extract_early_features(self, df: pd.DataFrame) -> pd.DataFrame:
        """Pivots 0h and 24h measurements per component. Later intervals are discarded here."""
        df_early = df[df["interval_hours"].isin(EARLY_INTERVALS)]
        pivot = df_early.pivot_table(
            index=["component_id", "lot_id"],
            columns="interval_hours",
            values=list(self.params_),
        ).reset_index()
        pivot.columns = [f"{c[0]}_{c[1]}" if c[1] != "" else c[0] for c in pivot.columns]
        pivot = pivot.dropna(subset=[f"{p}_{h}" for p in self.params_ for h in EARLY_INTERVALS])
        return pivot.sort_values(["lot_id", "component_id"]).reset_index(drop=True)

    def lot_profiles(self, piv: pd.DataFrame) -> Dict[Any, Dict[str, Dict[str, float]]]:
        """Per-lot robust location/scale of the 0h/24h average, computed from the scored lot itself."""
        profiles: Dict[Any, Dict[str, Dict[str, float]]] = {}
        for lot_id, lot_data in piv.groupby("lot_id"):
            profile: Dict[str, Dict[str, float]] = {}
            for p in self.params_:
                v_avg = (lot_data[f"{p}_0"].to_numpy() + lot_data[f"{p}_24"].to_numpy()) / 2.0
                profile[p] = {"median": float(np.median(v_avg)), "mad": self._compute_mad(v_avg)}
            profiles[lot_id] = profile
        return profiles

    def _lot_normalise(self, piv: pd.DataFrame) -> Tuple[np.ndarray, np.ndarray]:
        Z, Z0, _ = self._lot_normalise_with_stats(piv)
        return Z, Z0

    def _lot_normalise_with_stats(self, piv: pd.DataFrame):
        profiles = self.lot_profiles(piv)
        n = len(piv)
        Z = np.zeros((n, len(self.params_)))
        Z0 = np.zeros((n, len(self.params_)))
        stats: Dict[str, Dict[str, np.ndarray]] = {}
        lot_ids = piv["lot_id"].to_numpy()
        for j, p in enumerate(self.params_):
            med = np.array([profiles[lot][p]["median"] for lot in lot_ids])
            mad = np.array([profiles[lot][p]["mad"] for lot in lot_ids])
            v0 = piv[f"{p}_0"].to_numpy()
            v24 = piv[f"{p}_24"].to_numpy()
            Z[:, j] = ((v0 + v24) / 2.0 - med) / mad
            Z0[:, j] = (v0 - med) / mad
            stats[p] = {"value": (v0 + v24) / 2.0, "median": med, "mad": mad}
        return Z, Z0, stats

    def _growth(self, piv: pd.DataFrame) -> Dict[str, Dict[str, np.ndarray]]:
        """Relative change 0h -> 24h per parameter: log growth, its lot median and the robust z vs the own lot."""
        out: Dict[str, Dict[str, np.ndarray]] = {}
        for p in self.params_:
            g = pd.Series(np.log(np.maximum(piv[f"{p}_24"].to_numpy(float), 1e-6)
                                 / np.maximum(piv[f"{p}_0"].to_numpy(float), 1e-6)))
            lot = piv["lot_id"].to_numpy()
            med = g.groupby(lot).transform("median")
            mad = (g - med).abs().groupby(lot).transform("median").clip(lower=self.GROWTH_MAD_FLOOR)
            out[p] = {"growth": g.to_numpy(), "median": med.to_numpy(), "z": ((g - med) / mad).to_numpy()}
        return out

    def fit(self, df: pd.DataFrame) -> LotOutlierDetector:
        """Fits Ledoit-Wolf covariance and Isolation Forest on lot-normalised (MAD-unit) training data."""
        self.params_ = available_params(df)
        if not self.params_:
            raise ValueError("no parameter has both 0h and 24h readings")
        piv = self._extract_early_features(df)
        Z, _ = self._lot_normalise(piv)

        # In lot-normalised space every lot's median sits at the origin.
        self.covariance_estimator_ = LedoitWolf(assume_centered=True).fit(Z)
        self.isolation_forest_ = IsolationForest(
            n_estimators=100,
            contamination=self.isolation_forest_contamination,
            random_state=self.random_state,
        ).fit(Z)

        iso_raw = -self.isolation_forest_.decision_function(Z)
        self.iso_norm_params_ = {
            "p5": float(np.percentile(iso_raw, 5)),
            "p95": float(np.percentile(iso_raw, 95)),
        }
        return self

    def predict(self, df: pd.DataFrame) -> pd.DataFrame:
        """Module A metrics for every component with complete 0h/24h readings."""
        if self.covariance_estimator_ is None or self.isolation_forest_ is None:
            raise RuntimeError("LotOutlierDetector must be fitted prior to calling predict().")

        piv = self._extract_early_features(df)
        Z, Z0, lot_stats = self._lot_normalise_with_stats(piv)

        prec = self.covariance_estimator_.precision_
        mahalanobis_dists = np.sqrt(np.maximum(0.0, np.sum(Z @ prec * Z, axis=1)))

        iso_raw = -self.isolation_forest_.decision_function(Z)
        p5, p95 = self.iso_norm_params_["p5"], self.iso_norm_params_["p95"]
        s_iso = np.clip((iso_raw - p5) / (p95 - p5 + 1e-6), 0.0, 1.0)

        # Univariate extreme deviation (LEVEL_OUTLIER-type signatures)
        max_abs_z = np.maximum(np.max(np.abs(Z0), axis=1), np.max(np.abs(Z), axis=1))
        s_univ = np.clip((max_abs_z - 2.5) / 2.0, 0.0, 1.0)

        # Simultaneous positive excursion across all parameters (SUBTLE_MULTIVARIATE-type)
        z_pos_sum = np.sum(np.maximum(0.0, Z), axis=1)
        s_joint = np.clip((z_pos_sum - 3.2) / 2.2, 0.0, 1.0)
        s_maha = np.clip((mahalanobis_dists - 1.6) / 2.0, 0.0, 1.0)

        blended = 0.35 * s_maha + 0.35 * s_univ + 0.15 * s_joint + 0.15 * s_iso
        composite = np.clip(np.maximum(blended, np.maximum(s_univ * 0.95, s_joint * 0.90)), 0.0, 1.0)

        # Exact additive decomposition of the decision score: contribution_p = max(0, level z) + max(0, growth z).
        growth = self._growth(piv)
        level_part = np.maximum(0.0, Z)
        growth_part = np.column_stack([np.maximum(0.0, growth[p]["z"]) for p in self.params_]) * float(self.use_growth_)
        decision = np.sum(level_part + growth_part, axis=1)

        out = pd.DataFrame(
            {
                "component_id": piv["component_id"].to_numpy(),
                "lot_id": piv["lot_id"].to_numpy(),
                "module_a_score": np.round(decision, 4),
                "module_a_composite": np.round(composite, 4),
                "module_a_mahalanobis": np.round(mahalanobis_dists, 4),
                "module_a_isolation": np.round(s_iso, 4),
                "module_a_flag": decision >= self.threshold,
            }
        )
        for p in self.PARAMETERS:  # parameters absent from the data are reported as NaN, never imputed
            if p not in self.params_:
                for c in ("robust_z", "a_contrib", "a_value", "a_lot_median", "a_lot_mad", "a_growth", "a_lot_growth", "a_growth_z"):
                    out[f"{c}_{p}"] = np.nan
        for j, p in enumerate(self.params_):
            out[f"robust_z_{p}"] = np.round(Z[:, j], 3)
            out[f"a_contrib_{p}"] = np.round(level_part[:, j] + growth_part[:, j], 4)
            out[f"a_growth_{p}"] = np.round(np.expm1(growth[p]["growth"]), 5)
            out[f"a_lot_growth_{p}"] = np.round(np.expm1(growth[p]["median"]), 5)
            out[f"a_growth_z_{p}"] = np.round(growth[p]["z"], 3) if self.use_growth_ else np.nan
            out[f"a_value_{p}"] = np.round(lot_stats[p]["value"], 4)
            out[f"a_lot_median_{p}"] = np.round(lot_stats[p]["median"], 4)
            out[f"a_lot_mad_{p}"] = np.round(lot_stats[p]["mad"], 5)
        return out
