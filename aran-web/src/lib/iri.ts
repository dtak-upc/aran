/** Local-name of an IRI, for compact display — everything after the last `/` or `#`. */
export const localName = (iri: string) =>
  iri.substring(Math.max(iri.lastIndexOf('/'), iri.lastIndexOf('#')) + 1);

/** {@link localName}, also cutting at the last `:` — for a value that may be a CURIE like `xsd:date`. */
export const localNameOrCurie = (iri: string) =>
  iri.substring(Math.max(iri.lastIndexOf('/'), iri.lastIndexOf('#'), iri.lastIndexOf(':')) + 1);

/** The prefix every source IRI of a dataset is minted under (`NxVocab.SOURCE_NS`). */
export const SOURCE_NS = 'http://www.essi.upc.edu/DTIM/NextiaDI/source/';

export function sourceIriPrefix(datasetId: string): string {
  return `${SOURCE_NS}${datasetId}/`;
}

/** The namespace every integrated class and property is minted under (`IntegrationVocab.INTEGRATION_NS`). */
export const INTEGRATION_NS = 'http://www.essi.upc.edu/DTIM/NextiaDI/integration/';

export const isIntegratedIri = (iri: string) => iri.startsWith(INTEGRATION_NS);

/**
 * The IRI fragment the server mints from a label — a twin of `Names.iriFragment` (aran-core),
 * pinned to its regex by iri.test.ts. For DISPLAY only: showing the name an integrated resource
 * will really get (a relationship typed `has author` is queried as `-[has_author]->`). Never use it
 * to build an identifier the server is expected to resolve — the server mints its own.
 */
export const IRI_FRAGMENT_UNSAFE = /[^A-Za-z0-9._-]/g;

export const iriFragment = (label: string) => label.replace(IRI_FRAGMENT_UNSAFE, '_');
