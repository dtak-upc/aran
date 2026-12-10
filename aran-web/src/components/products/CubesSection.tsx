import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '@/services/api';
import { errorMessage } from '@/lib/errors';
import { CmdHeader } from '@/components/CmdHeader';
import { PromptHeader } from '@/components/TerminalCard';
import { useJobsStore } from '@/stores/jobsStore';
import { ShapeAsCubeDialog } from '@/components/ShapeAsCubeDialog';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { useConfirm } from '@/components/ui/useConfirm';
import { localName } from '@/lib/iri';
import { worstStatus } from '@/lib/productFacts';
import { productPath } from '@/lib/objectPaths';
import { StatusBadge } from '@/components/products/ProductBadges';
import type { CubeDto, CubeProductRef, DataProduct, DataProductStatus } from '@/services/types';
import { Time } from '@/components/ui/Time';
import { Table, type TableColumn } from '@/components/ui/Table';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { PRODUCTS_READ_ONLY_NOTE, readOnlyProps } from '@/lib/projectAccess';

interface CubesSectionProps {
  projectId: string;
  /**
   * The project's products, which a cube's star products are among: a cube's status is its worst
   * member's (J6-F12: "a cube shows no status at all"), each member one link away.
   */
  products?: DataProduct[];
  /** The wizard's open state. Owned by `ProductsView` because the button that opens it lives in
   *  the products header — a cube is made of the same classes those products are. */
  shapeOpen: boolean;
  onShapeClose: () => void;
  /** Creating a cube writes one data product per star table, so the products list is stale. */
  onProductsChanged: () => void;
}

/** One cube of the list, with its status rolled up from the star products it is made of. */
interface CubeRow {
  cube: CubeDto;
  /** Its worst member's status; null when none of its products is in the project's list. */
  worst: DataProductStatus | null;
  /** The members that are not READY, each one link away. */
  needsAttention: CubeProductRef[];
}

function cubeRow(cube: CubeDto, products: DataProduct[]): CubeRow {
  const members = cube.products.map(ref => ({ ref, product: products.find(p => p.id === ref.id) ?? null }));
  return {
    cube,
    worst: worstStatus(members.flatMap(m => (m.product ? [m.product.status] : []))),
    needsAttention: members.filter(m => m.product && m.product.status !== 'READY').map(m => m.ref),
  };
}

const COLUMNS: TableColumn<CubeRow>[] = [
  { key: 'name', label: 'name', sortValue: (r) => r.cube.name },
  { key: 'status', label: 'status', title: "Its worst star product's status — what needs attention" },
  { key: 'fact', label: 'fact', sortValue: (r) => localName(r.cube.factClassIri) },
  { key: 'dimensions', label: 'dimensions', align: 'right', num: true, sortValue: (r) => r.cube.definition.dimensions.length },
  { key: 'created', label: 'created', sortValue: (r) => r.cube.createdAt },
  { key: 'actions', label: '', srLabel: 'actions', align: 'right', sticky: 'right' },
];

/**
 * Everything the cube surface is: the list, the wizard, the `cube.yaml` viewer — and the only
 * place `api.listCubes` is called from.
 *
 * That last part is the point of the extraction. The surface is behind a deployment flag
 * (`aran.cubes.enabled`, published as `features.cubes` on `GET /api/me`), and with the flag off
 * the backend does not merely refuse the routes — `CubeController` is not a bean, so they answer
 * 404. Rendering this component conditionally makes "no panel" and "no cube request" one fact
 * instead of two guards that could drift apart: the fetch lives in its own effect here, and an
 * unmounted component runs no effect.
 */
export const CubesSection: React.FC<CubesSectionProps> = ({
  projectId, products = [], shapeOpen, onShapeClose, onProductsChanged,
}) => {
  // The products page above holds the note that says why; deleting a cube is a change.
  const { readOnlyReason } = useProjectPermissions(projectId);
  const [cubes, setCubes] = useState<CubeDto[]>([]);
  const [cubesError, setCubesError] = useState<string | null>(null);
  // The cube.yaml viewer, keyed off the cube whose YAML is on screen.
  const [yamlFor, setYamlFor] = useState<CubeDto | null>(null);
  const [yaml, setYaml] = useState<string | null>(null);
  const [yamlError, setYamlError] = useState<string | null>(null);
  const [confirm, confirmDialog] = useConfirm();

  const refreshCubes = (pid = projectId) => {
    if (!pid) return;
    api.listCubes(pid)
      .then(list => { setCubes(list); setCubesError(null); })
      .catch((e: unknown) => setCubesError(errorMessage(e, 'Failed to load cubes.')));
  };

  useEffect(() => {
    // Clears the previous project's cubes before fetching the new one's — a network fetch has
    // no render-time equivalent.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCubes([]);
    refreshCubes(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function removeCube(cube: CubeDto) {
    // A cube deletes the star it created — CubeService.delete removes every member product — so
    // the confirmation names them and, as for any delete that takes readable products with it,
    // asks for the cube's name typed back (C4's tiers).
    const ok = await confirm({
      title: `Delete cube "${cube.name}"?`,
      confirmLabel: 'Delete cube',
      testId: 'cube-delete',
      typeToConfirm: cube.name,
      consequences: [
        `Its ${cube.products.length} star products (fact + dimensions) are deleted with it: ${cube.products.map((p) => p.name).join(', ')}.`,
        'Anything reading those products over JDBC, the Iceberg catalog or an agent can no longer find them.',
        'This cannot be undone.',
      ],
    });
    if (!ok) return;
    try {
      await api.deleteCube(projectId, cube.id);
      refreshCubes();
    } catch (e: unknown) {
      setCubesError(errorMessage(e, 'Failed to delete the cube.'));
    }
  }

  function openYaml(cube: CubeDto) {
    setYamlFor(cube);
    setYaml(null);
    setYamlError(null);
    api.getCubeYaml(projectId, cube.id)
      .then(setYaml)
      .catch((e: unknown) => setYamlError(errorMessage(e, 'Failed to load cube.yaml.')));
  }

  return (
    <>
      {confirmDialog}
      {/* Cubes sit below the products table rather than in a section of their own: a cube is
          made of the same integrated classes, and creating one writes products here. */}
      <div className="bg-card border border-border rounded overflow-hidden">
        <CmdHeader
          command="Cubes"
          right={<span>{cubes.length} cube{cubes.length === 1 ? '' : 's'}</span>}
        />
        {cubesError && <ErrorBanner className="m-4 font-mono">{cubesError}</ErrorBanner>}
        {!projectId ? (
          <div className="p-4 text-[11px] font-mono text-muted-foreground">
            Choose a working project in the top bar to list its cubes.
          </div>
        ) : cubes.length === 0 ? (
          <div className="p-4 text-[11px] font-mono text-muted-foreground">
            No cubes yet. `shape as cube` walks a class into a star — fact, measures, dimensions,
            hierarchies — pre-filled from the evidence already profiled.
          </div>
        ) : (
          <Table
            caption="The project’s cubes"
            testId="cubes-list"
            className="min-w-[44rem] font-mono"
            columns={COLUMNS}
            rows={cubes.map((c) => cubeRow(c, products))}
            rowKey={(r) => r.cube.id}
            getRowTestId={(r) => `cube-row-${r.cube.name}`}
            renderCell={{
              name: ({ cube: c }) => <span className="text-foreground">{c.name}</span>,
              status: ({ cube: c, worst, needsAttention }) => (
                <span data-testid={`cube-status-${c.name}`}>
                  {worst ? (
                    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <StatusBadge status={worst} />
                      {needsAttention.map(ref => (
                        <Link key={ref.id} to={productPath(ref.id)} className="text-primary hover:underline">
                          {ref.name}
                        </Link>
                      ))}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </span>
              ),
              fact: ({ cube: c }) => (
                <span className="text-muted-foreground" title={c.factClassIri}>{localName(c.factClassIri)}</span>
              ),
              dimensions: ({ cube: c }) => <span className="text-muted-foreground">{c.definition.dimensions.length}</span>,
              created: ({ cube: c }) => <span className="text-muted-foreground"><Time at={c.createdAt} /></span>,
              actions: ({ cube: c }) => (
                <>
                  <button
                    // The cube's own definition: where the arrow keys land in each row.
                    data-row-primary
                    className="text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary"
                    onClick={() => openYaml(c)}
                    data-testid={`cube-yaml-${c.name}`}
                    title="The cube definition as its canonical cube.yaml"
                  >
                    view cube.yaml
                  </button>
                  <button
                    className="ml-2 text-[10px] px-2 py-1 border border-border rounded text-error hover:border-error"
                    onClick={() => void removeCube(c)}
                    data-testid={`cube-delete-${c.name}`}
                    {...readOnlyProps(readOnlyReason, PRODUCTS_READ_ONLY_NOTE)}
                  >
                    delete
                  </button>
                </>
              ),
            }}
          />
        )}
      </div>

      <ShapeAsCubeDialog
        open={shapeOpen}
        projectId={projectId}
        onClose={onShapeClose}
        onCreated={(cube) => {
          // Each star table materializes as its own job. Registered as started here, so the rows
          // re-read when those jobs end even if they finish before any list saw them run.
          for (const jobId of cube.jobIds) void useJobsStore.getState().started(jobId);
          refreshCubes();
          onProductsChanged();
        }}
      />

      <Dialog
        open={yamlFor !== null}
        onClose={() => setYamlFor(null)}
        label={`cube.yaml for ${yamlFor?.name ?? ''}`}
        maxWidth="max-w-3xl"
        className="font-mono"
        testId="cube-yaml-dialog"
      >
        <PromptHeader command={<>cat {yamlFor?.name}/cube.yaml</>} nbsp selectable />
        <div className="p-4 text-[11px]">
          {yamlError ? (
            <ErrorBanner className="p-2">{yamlError}</ErrorBanner>
          ) : yaml === null ? (
            <div className="text-muted-foreground">loading…</div>
          ) : (
            <pre className="bg-muted/30 border border-border rounded p-3 overflow-auto max-h-[60vh] text-foreground whitespace-pre">
              {yaml}
            </pre>
          )}
        </div>
      </Dialog>
    </>
  );
};
