import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { api } from '@/services/api';
import { errorMessage } from '@/lib/errors';
import { isDatasetJob, latestJob, resolveDatasetStatus } from '@/lib/jobs';
import { useJobsStore } from '@/stores/jobsStore';
import type { GraphData, SchemaNode } from './types';

/**
 * One side of the Align stage's pair: the dataset it browses, that dataset's source schema, the
 * element picked in it, and a schema read (bootstrap) started from it. `onChange` runs whenever
 * this side's dataset is chosen. `rowStatus` is a dataset's status in the page's dataset list.
 */
export function useSchemaSide({ onChange, rowStatus }: {
  onChange: () => void;
  rowStatus?: (datasetId: string) => string | undefined;
}) {
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, select] = useState<SchemaNode | null>(null);
  const [bootstrapping, setBootstrapping] = useState(false);
  /** Which load a graph response belongs to: a newer pick makes an older response stale. */
  const loadFor = useRef<string | null>(null);
  /** An element to pick once the schema loads — the deferred alignment's fix (J4-F8). */
  const pendingPick = useRef('');
  /** The live job stream, so leaving the view does not leave one open. */
  const watcher = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    watcher.current?.();
  }, []);

  const load = async (id: string) => {
    loadFor.current = id;
    setLoading(true);
    setError(null);
    select(null);
    try {
      const fetched = await api.fetchSourceGraph(id);
      if (loadFor.current !== id) return;
      const usable = !fetched.empty && fetched.nodes && fetched.nodes.length > 0 ? fetched : null;
      setGraph(usable);
      // The deferred alignment's fix: pick the class it asked for once its schema is here.
      const want = pendingPick.current;
      if (usable && want) {
        const node = usable.nodes.find((n) => n.iri === want);
        if (node) select(node);
        pendingPick.current = '';
      }
    } catch (err: unknown) {
      if (loadFor.current !== id) return;
      setError(errorMessage(err, 'Failed to load graph'));
      setGraph(null);
    } finally {
      if (loadFor.current === id) setLoading(false);
    }
  };

  // A dataset picked while a job it did not start still reads its schema (an upload's own read)
  // answers an empty graph; the side says the schema is being read, and reads it again once that
  // job has ended.
  const datasetJob = useJobsStore((s) => (datasetId
    ? latestJob(Object.values(s.jobs), (j) => isDatasetJob(j, datasetId))
    : null));
  const reading = datasetId !== null && rowStatus !== undefined
    && resolveDatasetStatus(rowStatus(datasetId), datasetJob).live;
  const readingFor = useRef<string | null>(null);
  const loadAfterRead = useEffectEvent((id: string) => { void load(id); });
  useEffect(() => {
    if (datasetId === null) {
      readingFor.current = null;
    } else if (reading) {
      readingFor.current = datasetId;
    } else if (readingFor.current === datasetId) {
      readingFor.current = null;
      loadAfterRead(datasetId);
    }
  }, [datasetId, reading]);

  // Choosing a dataset only browses it (J4-F15): enrolment is the explicit "Enroll in model".
  const choose = (id: string) => {
    onChange();
    setDatasetId(id || null);
    select(null);
    setGraph(null);
    setError(null);
    if (id) void load(id);
    else loadFor.current = null;
  };

  /** Read a dataset's schema from its source — the graph is loaded when the job says it was written. */
  const bootstrap = async (id: string) => {
    setBootstrapping(true);
    setError(null);
    watcher.current?.();
    watcher.current = null;
    try {
      const { jobId } = await api.bootstrapDataset(id);
      watcher.current = api.jobEvents(jobId, (job) => {
        if (job.status === 'SUCCEEDED') {
          setBootstrapping(false);
          void load(id);
        } else if (job.status === 'FAILED' || job.status === 'CANCELLED') {
          setBootstrapping(false);
          setError(job.errorMessage ?? 'Bootstrapping failed without a message.');
        }
      });
    } catch (err: unknown) {
      setError(errorMessage(err, 'Bootstrapping process encountered an error'));
      setBootstrapping(false);
    }
  };

  /** Pick `iri` when this side's schema next loads (the deferred alignment's "Align these classes"). */
  const pickOnLoad = (iri: string) => {
    pendingPick.current = iri;
  };

  /** A project switch: nothing browsed, no schema, nothing picked. */
  const resetForProject = () => {
    setDatasetId(null);
    setGraph(null);
    select(null);
  };

  return {
    datasetId, graph, loading, error, selected, bootstrapping: bootstrapping || (reading && !graph),
    load, choose, bootstrap, select, pickOnLoad, resetForProject,
  };
}
