/**
 * The Alignments page's stages (UI Tier C2): Enroll · Align · Review · Compile · Promote, as
 * four tabs — compile and promote share the stage that holds the draft. The stage is in the
 * address (`?stage=`), so a reload or a shared link opens the same stage.
 */
export type AlignStage = 'sources' | 'align' | 'review' | 'compile';

export const ALIGN_STAGES: readonly AlignStage[] = ['sources', 'align', 'review', 'compile'];

/** The panel every stage tab controls. */
export const ALIGN_STAGE_PANEL_ID = 'align-stage-panel';

/**
 * The id of a stage's tab — what the panel is labelled by. The Review and Compile tabs carry the
 * guided tour's anchors for their stages, which are not on the page until opened.
 */
export function stageTabId(stage: AlignStage): string {
  if (stage === 'review') return 'tour-align-suggestions';
  if (stage === 'compile') return 'tour-align-integrate';
  return `align-stage-tab-${stage}`;
}

/**
 * Whether opening Compile should run the Check now: once per model state, only on that stage, and
 * never while a compile runs — the check describes what a rebuild would build, so a check running
 * beside the rebuild it describes reads the same sources twice for nothing (C2 review). A compile
 * is running when this page started or re-attached one, or when the model read names one still in
 * flight (the bundle is read before the page re-attaches to it). It runs once the compile ends.
 */
export function autoCheckDue(s: {
  stage: AlignStage;
  projectId: string | null;
  modelRead: boolean;
  /** The model state the last check described, and the model state now. */
  checkedSignature: string | null;
  signature: string;
  compiling: boolean;
}): boolean {
  if (s.stage !== 'compile' || !s.projectId || !s.modelRead) return false;
  if (s.compiling) return false;
  return s.checkedSignature !== s.signature;
}
