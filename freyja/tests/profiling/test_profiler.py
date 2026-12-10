from unittest.mock import MagicMock

from freyja.profiling.profiler import ProfileOptions, profile_snapshot


def test_profile_snapshot_empty():
    executor = MagicMock()
    executor.fetch_columns.return_value = [("col1", "VARCHAR")]

    # Empty table scalar result
    executor.fetch_row.return_value = {
        "row_count": 0,
        "c0__non_null": 0,
        "c0__cardinality": 0,
        "c0__entropy": 0,
        "c0__first_word": None,
        "c0__last_word": None,
        "c0__len_max_word": 0,
        "c0__len_min_word": 0,
        "c0__len_avg_word": 0,
        "c0__number_words": 0,
        "c0__words_cnt_max": 0,
        "c0__words_cnt_min": 0,
        "c0__words_cnt_avg": 0,
        "c0__words_cnt_sd": 0,
    }

    result = profile_snapshot(executor, ProfileOptions())
    assert result.row_count == 0
    assert len(result.columns) == 0


def test_profile_snapshot_with_data():
    executor = MagicMock()
    executor.fetch_columns.return_value = [("col1", "VARCHAR")]

    def mock_fetch_row(sql):
        if "COUNT(*) AS row_count" in sql:
            return {
                "row_count": 100,
                "c0__non_null": 100,
                "c0__cardinality": 10,
                "c0__entropy": 2.5,
                "c0__first_word": "a",
                "c0__last_word": "z",
                "c0__len_max_word": 5,
                "c0__len_min_word": 1,
                "c0__len_avg_word": 3.0,
                "c0__number_words": 1,
                "c0__words_cnt_max": 1,
                "c0__words_cnt_min": 1,
                "c0__words_cnt_avg": 1.0,
                "c0__words_cnt_sd": 0.0,
            }
        else:
            return {
                "freq_avg": 10.0,
                "freq_min": 1,
                "freq_max": 20,
                "freq_sd": 2.0,
                "freq_iqr": 5,
                "freq_skew": 0.1,
                "freq_kurt": 0.2,
                "freq_q": [1, 2, 3, 4, 5, 6, 7],
                "common_values": ["apple", "banana"]
            }

    executor.fetch_row.side_effect = mock_fetch_row

    result = profile_snapshot(executor, ProfileOptions(max_concurrent_column_queries=1))

    assert result.row_count == 100
    assert len(result.columns) == 1

    col_prof = result.columns[0]
    assert col_prof.column_name == "col1"
    assert col_prof.metrics["cardinality"] == 10
    assert col_prof.metrics["frequency_avg"] == 10.0
    assert col_prof.metrics["val_pct_max"] == 0.2  # 20 / 100


def _scalars(i: int, non_null: int, cardinality: int) -> dict:
    return {
        f"c{i}__non_null": non_null,
        f"c{i}__cardinality": cardinality,
        f"c{i}__entropy": 0,
        f"c{i}__first_word": None,
        f"c{i}__last_word": None,
        f"c{i}__len_max_word": 0,
        f"c{i}__len_min_word": 0,
        f"c{i}__len_avg_word": 0,
        f"c{i}__number_words": 0,
        f"c{i}__words_cnt_max": 0,
        f"c{i}__words_cnt_min": 0,
        f"c{i}__words_cnt_avg": 0,
        f"c{i}__words_cnt_sd": 0,
    }


def test_an_all_null_column_is_reported_as_excluded_never_silently_dropped():
    """J3-F10: an all-NULL column has no distribution to measure, so it carries no profile, but the
    run names it, so a reader looking for the column learns why it is not there."""
    executor = MagicMock()
    executor.fetch_columns.return_value = [("full_name", "VARCHAR"), ("fax", "VARCHAR")]

    def mock_fetch_row(sql):
        if "COUNT(*) AS row_count" in sql:
            return {"row_count": 50, **_scalars(0, 50, 40), **_scalars(1, 0, 0)}
        return {
            "freq_avg": 1.25, "freq_min": 1, "freq_max": 3, "freq_sd": 0.5, "freq_iqr": 1,
            "freq_skew": 0.0, "freq_kurt": 0.0, "freq_q": [1, 1, 1, 1, 2, 2, 3],
            "common_values": ["ada"],
        }

    executor.fetch_row.side_effect = mock_fetch_row

    result = profile_snapshot(executor, ProfileOptions(max_concurrent_column_queries=1))

    assert [c.column_name for c in result.columns] == ["full_name"]
    assert list(result.excluded) == ["fax"]
    assert "NULL" in result.excluded["fax"]
    assert result.errors == {}
    assert result.to_dict()["excluded"] == result.excluded
