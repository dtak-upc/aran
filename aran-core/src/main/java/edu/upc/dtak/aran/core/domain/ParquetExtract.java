package edu.upc.dtak.aran.core.domain;

import org.jspecify.annotations.NullMarked;

/**
 * What every extractor port hands back: parquet bytes and how many rows (a tap's records) are in
 * them. One type for all four ports, whose {@code extract} signatures stay separate because each
 * kind authenticates differently; what they produce does not differ.
 */
@NullMarked
public record ParquetExtract(byte[] parquet, long rowCount) {}
