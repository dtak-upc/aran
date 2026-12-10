import { useState, type ComponentProps } from 'react';
import { api } from '@/services/api';
import type { ProductAccessMode } from '@/services/types';
import { useProjectsStore } from '@/stores/projectsStore';
import { errorCodeOf, errorMessage } from '@/lib/errors';
import { formatRelative } from '@/lib/format';
import { defaultProductProject } from '@/lib/productProject';
import { editorDiverged, statementFor, type LastRun, type QueryLang } from '@/lib/workbenchRun';
import type { Worksheet } from '@/lib/worksheetTabs';
import { originNote, productOrigin } from '@/lib/worksheetStore';
import type { SaveAsProductDialog } from '../SaveAsProductDialog';
import { useProjectPermissionsOf } from '@/hooks/useProjectPermissions';
import { useJobsStore } from '@/stores/jobsStore';

/**
 * The workbench's "Save as data product": the dialog's fields, the save with its origin (W-B10),
 * and the run it was opened for. `open` captures that run and its tab — the dialog saves them,
 * whatever the editor holds by then (R3). `dialogProps` is null while the dialog is closed; the
 * page adds `onRunCurrent`, which runs the editor's query.
 */
export function useSaveAsProduct({ ws, text, lang, activeSchemaVersion }: {
  ws: Worksheet;
  /** The editor's text and tier, which the dialog compares with the run it saves. */
  text: string;
  lang: QueryLang;
  activeSchemaVersion: number | null;
}) {
  const allProjects = useProjectsStore((s) => s.projects);
  const loadProjects = useProjectsStore((s) => s.load);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  // Saving a product is a change: only a project the caller may change is offered, and the
  // workbench's own project (the one the query ran against) says why when it is not one.
  const permissionsOf = useProjectPermissionsOf();
  const projects = allProjects.filter((p) => permissionsOf(p.id).canChange);
  const blockedReason = permissionsOf(activeProjectId).readOnlyReason;
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);

  const [productDialog, setProductDialog] = useState(false);
  const [productProjectId, setProductProjectId] = useState('');
  const [productName, setProductName] = useState('');
  const [productDescription, setProductDescription] = useState('');
  // MATERIALIZED by default (Phase 5): the choice made least often is the one to opt into.
  const [productAccessMode, setProductAccessMode] = useState<ProductAccessMode>('MATERIALIZED');
  const [productSaving, setProductSaving] = useState(false);
  const [productError, setProductError] = useState<string | null>(null);
  const [productSavedId, setProductSavedId] = useState<string | null>(null);
  /** The first build "save and build" started — followed in the jobs store like any page's materialize. */
  const [productBuildJobId, setProductBuildJobId] = useState<string | null>(null);
  /** Why that build could not start; the product stays saved. */
  const [productBuildError, setProductBuildError] = useState<string | null>(null);
  /** Between the create's answer and the build start's: the product exists, its job does not yet. */
  const [productBuildStarting, setProductBuildStarting] = useState(false);
  /** Why the saved product records no origin although one was sent — said in the saved note. */
  const [productOriginDropped, setProductOriginDropped] = useState<string | null>(null);
  /** The run the dialog was opened for — what it saves, whatever the editor holds by then (R3). */
  const [productRun, setProductRun] = useState<LastRun | null>(null);
  /** The tab that run is in — what the product records as its origin, with the saved worksheet (W-B10). */
  const [productTabId, setProductTabId] = useState<string | null>(null);
  const productTargetId = defaultProductProject(productProjectId, activeProjectId, projects);

  function openProductDialog(lastRun: LastRun | null, tabId: string) {
    setProductRun(lastRun);
    setProductTabId(tabId);
    setProductError(null);
    setProductSavedId(null);
    setProductBuildJobId(null);
    setProductBuildError(null);
    setProductBuildStarting(false);
    setProductOriginDropped(null);
    setProductAccessMode('MATERIALIZED');
    setProductDialog(true);
    if (allProjects.length === 0) void loadProjects();
  }

  /** `build`: start the product's first build once it is saved — a VIRTUAL product has none. */
  async function saveProduct(build: boolean) {
    const stmt = statementFor('save', { text, lang }, productRun);
    if (!stmt || stmt.lang !== 'oql' || !productTargetId || !productName.trim()) return;
    setProductSaving(true);
    setProductError(null);
    setProductOriginDropped(null);
    const body = {
      name: productName.trim(),
      description: productDescription.trim() || undefined,
      oql: stmt.text,
      accessMode: productAccessMode,
    };
    const origin = productTabId ? productOrigin(ws, productTabId, productTargetId, productRun) : null;
    try {
      let created;
      try {
        created = await api.createProduct(productTargetId, { ...body, ...(origin ?? {}) });
      } catch (e: unknown) {
        // The origin is optional metadata (W-B10): one the server no longer recognises — the
        // worksheet deleted, or saved without this tab, elsewhere since this browser bound it —
        // must not stop the product being made. It is made without, and the saved note says so.
        if (!origin || errorCodeOf(e) !== 'ORIGIN_NOT_SAVED') throw e;
        created = await api.createProduct(productTargetId, body);
        setProductOriginDropped(
          `It does not record where it came from: “${ws.binding?.title ?? 'the worksheet'}” was deleted, or saved without this tab, `
            + 'since this browser opened it. Save the worksheet again to link future products to it.',
        );
      }
      // Confirmed before the build start is answered: a form still on screen with "cancel" while
      // the product already exists invites a second save, which the taken name then refuses.
      setProductSavedId(created.id);
      // "open data products" lands on this product's project (J6-F5).
      setActiveProject(productTargetId);
      if (build && productAccessMode === 'MATERIALIZED') {
        // Started after whichever create succeeded, so the origin fallback above holds. A refused
        // start (a licence limit, a role taken away since the dialog opened) leaves the product
        // saved as DRAFT: it is never deleted, and the dialog says why it did not build.
        setProductBuildStarting(true);
        try {
          const { jobId } = await api.materializeProduct(productTargetId, created.id);
          setProductBuildJobId(jobId);
          void useJobsStore.getState().started(jobId);
        } catch (e: unknown) {
          setProductBuildError(errorMessage(e, 'The build could not start.'));
        } finally {
          setProductBuildStarting(false);
        }
      }
    } catch (e: unknown) {
      setProductError(errorMessage(e, 'failed to save data product'));
    } finally {
      setProductSaving(false);
    }
  }

  const dialogProps: Omit<ComponentProps<typeof SaveAsProductDialog>, 'onRunCurrent'> | null = productDialog ? {
    projects,
    projectId: productTargetId,
    onProjectIdChange: setProductProjectId,
    name: productName,
    onNameChange: setProductName,
    description: productDescription,
    onDescriptionChange: setProductDescription,
    accessMode: productAccessMode,
    onAccessModeChange: setProductAccessMode,
    schemaVersionNumber: productRun?.schemaVersion ?? activeSchemaVersion,
    definition: productRun?.lang === 'oql' ? productRun.text : undefined,
    diverged: editorDiverged(productRun, text, lang),
    ranAgo: productRun?.ranAt ? formatRelative(productRun.ranAt) : null,
    // Read while the dialog is open; the saved version it compares with is parsed once
    // per binding (worksheetTabs.savedTabText), not on every render.
    originNote: productTabId ? originNote(ws, productTabId, productTargetId, productRun) : null,
    saving: productSaving,
    error: productError,
    savedId: productSavedId,
    originDropped: productOriginDropped,
    buildJobId: productBuildJobId,
    buildError: productBuildError,
    buildStarting: productBuildStarting,
    onSave: (build: boolean) => void saveProduct(build),
    onClose: () => setProductDialog(false),
  } : null;

  return { open: openProductDialog, close: () => setProductDialog(false), dialogProps, blockedReason };
}
