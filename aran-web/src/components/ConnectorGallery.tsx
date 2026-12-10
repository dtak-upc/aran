import React, { useId } from 'react';
import type { RepositoryKindSpec, RepositoryType } from '@/services/types';
import { REPOSITORY_TYPE_LABELS, REPOSITORY_TYPE_ORDER } from '@/lib/repositoryKinds';
import { capabilityChip, KIND_SUMMARY, maturityBadge, unavailableReason } from '@/lib/connectorGallery';
import { ErrorNotice } from '@/components/ErrorNotice';

interface ConnectorGalleryProps {
  /** The published kind schema; null while it loads or when it could not be read. */
  kinds: RepositoryKindSpec[] | null;
  /** Why the schema could not be read — the cards still offer every kind, without its facts. */
  error?: unknown;
  onRetry?: () => void;
  value: RepositoryType;
  onChange: (type: RepositoryType) => void;
  /** An edit: the kind of a stored repository does not change, so only its card is shown. */
  fixed?: boolean;
  disabled?: boolean;
  /**
   * What another read already knows a kind cannot do here, by its `unavailableReason` code — used
   * only while the published schema is missing (loading, or failed). The Singer tap list answers
   * "no taps configured" on its own; without this, a failed kinds read offered a tap kind no form
   * could save (J2-F32's own path).
   */
  knownUnavailable?: Partial<Record<RepositoryType, string>>;
}

/**
 * The connector gallery (audit J2-F18): every repository kind as a card with what it can do, how
 * mature it is, and — when this instance cannot serve it — why not, drawn from the server's
 * published kind schema rather than from sentences in the form. A radio group: arrow keys move
 * between kinds, and a kind that cannot be picked is disabled with its reason beside it.
 *
 * The facts come from `GET /api/repository-types`; when that read fails the cards still offer
 * every kind (registering must not depend on it) and say that the facts are missing, with Retry.
 * Exemplars: Fivetran's and Airbyte's connector catalogs (a card per connector, its release stage,
 * what it syncs), Databricks' "Add data" gallery.
 */
export const ConnectorGallery: React.FC<ConnectorGalleryProps> = ({
  kinds, error, onRetry, value, onChange, fixed = false, disabled = false, knownUnavailable = {},
}) => {
  const name = useId();
  const byType = new Map((kinds ?? []).map((k) => [k.type, k] as const));
  const shown = fixed ? [value] : REPOSITORY_TYPE_ORDER;

  return (
    <fieldset className="space-y-2" data-testid="repo-kind-gallery">
      <legend className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground mb-1">
        {fixed ? 'connector' : 'choose a connector'}
      </legend>
      {!!error && !fixed && (
        <ErrorNotice compact testId="repo-kinds-load-error"
          title="Couldn't load what each kind can do — every kind is still offered."
          error={error} onRetry={onRetry} />
      )}
      <div role="radiogroup" aria-label="Repository kind" className={`grid gap-2 ${fixed ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
        {shown.map((type) => {
          const spec = byType.get(type);
          // The published schema decides; without it, what another read already knows does.
          const reasonCode = spec ? (spec.available ? null : spec.unavailableReason ?? 'UNAVAILABLE') : knownUnavailable[type] ?? null;
          const off = reasonCode !== null && value !== type;
          const badge = spec ? maturityBadge(spec.maturity) : null;
          const reasonId = `${name}-${type}-reason`;
          const nameId = `${name}-${type}-name`;
          const badgeId = `${name}-${type}-badge`;
          const summaryId = `${name}-${type}-summary`;
          const capsId = `${name}-${type}-caps`;
          // The radio is named by the kind alone and described by the rest. Labelled by its whole
          // card, it was a paragraph — name, summary, every chip, the reason — read on every arrow
          // key (C3 review). The description is read after it, once, and can be skipped.
          const describedBy = [badge ? badgeId : null, summaryId, spec ? capsId : null, off ? reasonId : null]
            .filter(Boolean).join(' ');
          // Only the card's own facts dim; the reason stays at full contrast — it is the one
          // sentence that says why (WCAG exempts inactive controls, not their explanation).
          const dim = off ? 'opacity-60' : '';
          return (
            <label
              key={type}
              data-testid={`repo-kind-${type}`}
              data-selected={value === type}
              className={`flex flex-col gap-1.5 rounded border px-3 py-2.5 transition-colors ${
                value === type ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/10'
              } ${off || fixed || disabled ? 'cursor-default' : 'cursor-pointer'}`}
            >
              <span className={`flex items-center gap-2 ${dim}`}>
                <input
                  type="radio"
                  name={name}
                  value={type}
                  checked={value === type}
                  disabled={off || fixed || disabled}
                  aria-labelledby={nameId}
                  aria-describedby={describedBy}
                  onChange={() => onChange(type)}
                  className="accent-primary"
                />
                <span id={nameId} className="text-[12.5px] font-semibold text-foreground">{REPOSITORY_TYPE_LABELS[type]}</span>
                {badge && (
                  <span id={badgeId} title={badge.title}
                    className="ml-auto font-mono text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded-sm border border-warning/40 text-warning">
                    {badge.label}
                  </span>
                )}
              </span>
              <span id={summaryId} className={`text-[11px] leading-snug text-muted-foreground ${dim}`}>{KIND_SUMMARY[type]}</span>
              {spec && (
                // The chips as one sentence for the radio's description: the list below names
                // itself ("What … can do"), and a description built from it would read that name
                // instead of the chips. Hidden, so browsing the card reads the list only once.
                <span id={capsId} hidden>
                  {`Can: ${spec.capabilities.map((c) => {
                    const chip = capabilityChip(c);
                    return chip.note ? `${chip.label} (${chip.note})` : chip.label;
                  }).join(', ')}.`}
                </span>
              )}
              {spec && (
                // A list, so "what it can do" is announced with its count; aria-label on a plain
                // span is not exposed to assistive tech.
                <span role="list" className={`flex flex-wrap gap-1 ${dim}`} aria-label={`What ${REPOSITORY_TYPE_LABELS[type]} can do`}>
                  {spec.capabilities.map((c) => {
                    const chip = capabilityChip(c);
                    return (
                      <span role="listitem" key={c.capability} title={chip.note ?? undefined}
                        className="font-mono text-[9px] px-1.5 py-0.5 rounded-sm border border-border text-foreground/80">
                        {chip.label}{chip.note ? '*' : ''}
                        {chip.note && <span className="sr-only"> ({chip.note})</span>}
                      </span>
                    );
                  })}
                </span>
              )}
              {off && (
                <span id={reasonId} className="text-[10.5px] text-foreground" data-testid={`repo-kind-${type}-unavailable`}>
                  {unavailableReason(reasonCode)}
                </span>
              )}
            </label>
          );
        })}
      </div>
      {kinds && !fixed && (
        <p className="font-mono text-[9.5px] text-muted-foreground">* depends on the engine, or on federation being on.</p>
      )}
    </fieldset>
  );
};
