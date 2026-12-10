import React from 'react';
import { Check } from 'lucide-react';
import { pipelineSteps, type PipelineInputs, type PipelineStep } from '@/lib/pipelineSteps';
import { ALIGN_STAGE_PANEL_ID, type AlignStage } from '@/lib/alignStages';
import { rovingTabIndex } from '@/components/ui/rovingTabs';

/**
 * The integration pipeline as the page's navigation: enroll → align → review → compile · promote
 * (the Alignments stage layout, UI Tier C2). Each stage owns the
 * page while it is open — Align owns the pair of schemas, Review the suggestion list, Compile the
 * check, the draft and the promote — instead of five equal-weight panels stacked on one page.
 *
 * What each step says is the server's state (`lib/pipelineSteps`, J4-F5), so it survives a reload
 * and agrees with the dashboard; "current" marks where the work stands, the selected tab where
 * the person is looking. WAI-ARIA tabs: one tab stop, arrows and Home/End move between stages,
 * each tab controls the one stage panel (Snowsight's and Foundry Pipeline Builder's stage bars).
 */
interface StepperInputs extends PipelineInputs {
  stage: AlignStage;
  onStageChange: (stage: AlignStage) => void;
}

interface StageTab {
  stage: AlignStage;
  label: string;
  sub: string;
  state: PipelineStep['state'];
}

/** Four tabs over the five steps: compile and promote share the stage that holds the draft. */
function stageTabs(steps: PipelineStep[]): StageTab[] {
  const [enroll, align, review, compile, promote] = steps;
  const compileState: PipelineStep['state'] = promote.state === 'done'
    ? 'done'
    : compile.state === 'current' || promote.state === 'current' ? 'current' : compile.state;
  return [
    { stage: 'sources', label: enroll.label, sub: enroll.sub, state: enroll.state },
    { stage: 'align', label: align.label, sub: align.sub, state: align.state },
    { stage: 'review', label: review.label, sub: review.sub, state: review.state },
    { stage: 'compile', label: `${compile.label} · ${promote.label}`, sub: `${compile.sub} · ${promote.sub}`, state: compileState },
  ];
}

/**
 * One stage tab. Its tour anchor is written literally where it is used (`tourRegistry.test` reads
 * the source for `id="…"`): the Review and Compile tabs are the tour's anchors for their stages,
 * which are not on the page until opened.
 */
const Tab: React.FC<{
  tab: StageTab; index: number; selected: boolean; id?: string;
  onSelect: () => void; onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
}> = ({ tab, index, selected, id, onSelect, onKeyDown }) => (
  <button
    type="button"
    role="tab"
    id={id ?? `align-stage-tab-${tab.stage}`}
    data-testid={`align-stage-${tab.stage}`}
    data-state={tab.state}
    aria-selected={selected}
    aria-controls={ALIGN_STAGE_PANEL_ID}
    tabIndex={selected ? 0 : -1}
    onClick={onSelect}
    onKeyDown={onKeyDown}
    className={`flex items-center gap-2.5 shrink-0 rounded-md px-3 py-1.5 text-left border focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      selected ? 'bg-primary/10 border-primary/40' : 'border-transparent hover:bg-muted/40'
    }`}
  >
    <span
      aria-hidden="true"
      className={`w-6 h-6 rounded-full flex items-center justify-center text-[12px] font-bold shrink-0 ${
        tab.state === 'done'
          ? 'bg-success/10 border border-success/50 text-success'
          : tab.state === 'current'
            ? 'bg-primary text-primary-foreground'
            : 'bg-muted border border-input text-muted-foreground'
      }`}
    >
      {tab.state === 'done' ? <Check size={12} strokeWidth={3} /> : index + 1}
    </span>
    <span className="flex flex-col leading-tight">
      <span className={`text-[13px] font-semibold ${selected ? 'text-primary' : 'text-foreground'}`}>{tab.label}</span>
      <span className="text-[12px] text-muted-foreground">{tab.sub}</span>
    </span>
    {tab.state === 'current' && <span className="sr-only">(current step)</span>}
  </button>
);

export const PipelineStepper: React.FC<StepperInputs> = (props) => {
  const tabs = stageTabs(pipelineSteps(props));
  /** Select the stage `i` steps along (wrapping) and move focus to its tab, as a tablist does. */
  const onKeyDown = (i: number) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const j = rovingTabIndex(e.key, i, tabs.length);
    if (j === null) return;
    e.preventDefault();
    props.onStageChange(tabs[j].stage);
    e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[j]?.focus();
  };
  const tabProps = (i: number) => ({
    tab: tabs[i],
    index: i,
    selected: props.stage === tabs[i].stage,
    onSelect: () => props.onStageChange(tabs[i].stage),
    onKeyDown: onKeyDown(i),
  });
  return (
    <div
      role="tablist"
      aria-label="Integration stages"
      data-testid="align-stepper"
      className="bg-card border border-border rounded-lg px-3 py-2 flex flex-wrap items-center gap-1 shrink-0"
    >
      <Tab {...tabProps(0)} />
      <Tab {...tabProps(1)} />
      <Tab {...tabProps(2)} id="tour-align-suggestions" />
      <Tab {...tabProps(3)} id="tour-align-integrate" />
    </div>
  );
};
