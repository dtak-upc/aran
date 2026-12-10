"""
Join scoring — the arithmetic behind ``/operators/distance`` and
``/operators/rank``.

Pure functions over column profiles and the distances between them; the
endpoints in ``freyja/api/profile_api.py`` validate a request, call these
and wrap what they return.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any, Protocol

import pandas as pd

from freyja.profiling import value_sketch
from freyja.profiling.metrics import DISTANCE_PATTERNS

# The ML ranker's input columns, in the order the committed model was fitted
# on. Never sort or dedupe it: the estimator reads its features by position.
ML_FEATURES: tuple[str, ...] = (
    'name_dist', 'frequency_max', 'uniqueness', 'first_word', 'frequency_4qo',
    'freq_word_containment', 'len_avg_word', 'words_cnt_max', 'frequency_6qo',
    'len_max_word', 'frequency_min', 'frequency_3qo', 'is_empty', 'frequency_iqr',
    'entropy', 'val_pct_std', 'words_cnt_min', 'cardinality', 'words_cnt_sd',
    'val_pct_max', 'len_min_word', 'words_cnt_avg',
)


class Profiled(Protocol):
    column_name: str
    metrics: Mapping[str, Any]


class Distanced(Protocol):
    name_distance: float
    metric_distances: Mapping[str, float]


def compute_levenshtein(a, b) -> int:
    """Levenshtein distance between two values, counted over code points; a missing value
    is as far as the other one is long."""
    if a is None and b is None:
        return 0
    if a is None:
        return len(str(b))
    if b is None:
        return len(str(a))
    return _code_point_distance(str(a), str(b))


# Counted over code points, as the ranker's training features were. jellyfish counts grapheme
# clusters instead, so a decomposed accent or a joined emoji would score lower than the model
# saw. Names and boundary words are short, so the quadratic loop is cheap.
def _code_point_distance(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1,
                               previous[j - 1] + (ca != cb)))
        previous = current
    return previous[-1]


def _pattern_distance(pattern: str, q_val: Any, c_val: Any) -> float:
    if pattern == "substraction":
        if q_val is None or c_val is None:
            return 0.0
        try:
            return float(q_val) - float(c_val)
        except (ValueError, TypeError):
            return 0.0
    if pattern == "containment":
        if q_val and c_val:
            q_set = set(q_val)
            c_set = set(c_val)
            union = len(q_set | c_set)
            return len(q_set & c_set) / union if union > 0 else 0.0
        return 0.0
    if pattern == "levenshtein":
        return float(compute_levenshtein(q_val, c_val))
    return 0.0


def metric_distances(query: Profiled, candidate: Profiled) -> tuple[dict[str, float], list[str]]:
    """
    The per-metric distances from ``query`` to ``candidate``, plus
    ``exact_mj`` and ``exact_k``; and the names of the columns, of these two,
    that carry no value sample.
    """
    distances = {
        metric: _pattern_distance(
            pattern, query.metrics.get(metric), candidate.metrics.get(metric),
        )
        for metric, pattern in DISTANCE_PATTERNS.items()
    }

    q_card = float(query.metrics.get("cardinality") or 0.0)
    c_card = float(candidate.metrics.get("cardinality") or 0.0)

    # MJ over each column's bottom-k value-hash sample (value_sketch), never over its
    # top-10 list: the top-10 is chosen by frequency, so a unique key's is its
    # lexicographic prefix — shared by every other surrogate key — and a foreign key's
    # rarely meets it. Scoring from those lists ranked an unrelated 1..300 serial column
    # above the real foreign key of a 1..1000 key (S13-2's closing review). A pair
    # without a sample on both sides is left UNSCORED — no exact_mj — rather than scored
    # from the top-10 again: rank() then gives it 0, and discovery drops a zero.
    q_sample = value_sketch.sample_of(query.metrics)
    c_sample = value_sketch.sample_of(candidate.metrics)
    unsampled: list[str] = []
    if q_sample is not None and c_sample is not None:
        distances["exact_mj"] = value_sketch.multiset_jaccard(q_sample, c_sample)
    else:
        unsampled = [
            col.column_name for col, sample in ((query, q_sample), (candidate, c_sample))
            if sample is None
        ]

    max_card = max(q_card, c_card)
    distances["exact_k"] = min(q_card, c_card) / max_card if max_card > 0 else 0.0
    return distances, unsampled


def exact_scores(distances: Iterable[Mapping[str, float]], strictness: float) -> list[float]:
    """Score each pair's ``exact_mj`` and ``exact_k`` against the truncated-normal priors."""
    from scipy.stats import truncnorm

    mu_v = [0.44 + 0.25 * strictness, 0.0 + 0.25 * strictness]
    sigma_v = [0.19, 0.28]

    a1, b1 = (-mu_v[0]) / sigma_v[0], (1.0 - mu_v[0]) / sigma_v[0]
    a2, b2 = (-mu_v[1]) / sigma_v[1], (1.0 - mu_v[1]) / sigma_v[1]

    MJmodel = truncnorm(a1, b1, scale=sigma_v[0], loc=mu_v[0])
    Kmodel = truncnorm(a2, b2, scale=sigma_v[1], loc=mu_v[1])

    scores = []
    for d in distances:
        # An unscored pair (/distance found no value sample on one side) has no exact_mj;
        # the MJ prior's CDF at 0 is 0, so it scores 0 and discovery drops it.
        mj = d.get("exact_mj", 0.0)
        k = d.get("exact_k", 0.0)
        scores.append(float(MJmodel.cdf(mj) * Kmodel.cdf(k)))
    return scores


def feature_frame(distances: Iterable[Distanced]) -> pd.DataFrame:
    """The ML ranker's input: one row per pair, ``ML_FEATURES`` in order, 0.0 for a gap."""
    rows = []
    for d in distances:
        row = {
            "name_dist": d.name_distance,
            **d.metric_distances
        }
        rows.append(row)

    df = pd.DataFrame(rows)

    for f in ML_FEATURES:
        if f not in df.columns:
            df[f] = 0.0

    # A list, not the tuple: pandas reads a tuple key as ONE column label.
    df = df[list(ML_FEATURES)]

    distances_numeric = df.apply(pd.to_numeric, errors='coerce')
    return distances_numeric.fillna(0.0)
