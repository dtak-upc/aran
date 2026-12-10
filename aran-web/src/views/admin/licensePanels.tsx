import { ExternalLink } from 'lucide-react'
import { Table, type TableColumn } from '@/components/ui/Table'
import type { DeploymentSetting, DeploymentSettings, LicenseFeature, LicenseSummary } from '@/services/types'
import { formatBytes, formatCount } from '@/lib/format'
import { CONFIGURATION_SECTIONS, docsUrl } from '@/lib/docsLinks'
import {
  featureWords, isUnlimited, licenceMoment, licenceSource, licenceStanding, planLabel, readOnlySentence,
} from '@/lib/licence'
import './licensePanels.css'

/**
 * Administration's two read-only answers to "what is this organization allowed, and what does this
 * deployment turn on" (UI audit J7-F12, J7-F15; D7): the License section and the Deployment block on
 * System. Neither changes anything — a licence is changed by whoever issues it and a deployment by
 * whoever runs it — so each says where a value comes from and links the page that says how to change
 * it, the way Fivetran's usage page and Databricks' workspace settings do.
 */

/** Every feature a licence can carry today, so one the plan lacks is listed as not included. */
const KNOWN_FEATURES: LicenseFeature[] = ['AUDIT_LOG_EXPORT']

/** Bytes, where 0 is a real figure ("0 B") rather than formatBytes' "no volume" dash. */
function bytes(n: number): string {
  return formatBytes(n, { zero: '0 B' })
}

/** How close a limit is, said beside its figure: near from 80 %, and at (or over) it in the words of what is then refused. */
interface Standing {
  tone: 'near' | 'at'
  words: string
}

const NEAR: Standing = { tone: 'near', words: 'near the limit' }

/**
 * A limit the server refuses once use REACHES it (`LicenseService`: members and projects at
 * `current >= max`, storage at `estimate + incoming > max`, so any upload once the estimate is at
 * it). A limit already reached was labelled "near the limit" (Tier D review).
 */
function reachStanding(used: number, max: number, refused: string): Standing | null {
  if (used >= max) return { tone: 'at', words: `at the limit: ${refused}` }
  return max > 0 && used / max >= 0.8 ? NEAR : null
}

/** Egress, which the server refuses only once use is PAST the limit (`used > max`). */
function egressStanding(used: number, max: number): Standing | null {
  if (used > max) return { tone: 'at', words: 'over the limit: exports and JDBC reads are refused' }
  if (used === max) return { tone: 'at', words: 'at the limit: the next export or JDBC read is the last one let through' }
  return max > 0 && used / max >= 0.8 ? NEAR : null
}

interface LimitRow {
  key: string
  label: string
  inUse: string
  allowed: string
  note?: string
  standing: Standing | null
}

const LIMIT_COLUMNS: TableColumn<LimitRow>[] = [
  { key: 'label', label: 'Limit', wrap: true },
  { key: 'inUse', label: 'In use', mono: true, wrap: true },
  { key: 'allowed', label: 'Allowed', mono: true },
]

function limitRows(license: LicenseSummary): LimitRow[] {
  const count = (key: string, label: string, used: number, max: number, refused: string): LimitRow => ({
    key, label, inUse: formatCount(used),
    allowed: isUnlimited(max) ? 'No limit' : formatCount(max),
    standing: isUnlimited(max) ? null : reachStanding(used, max, refused),
  })
  const window = license.egressWindowDays
  return [
    count('members', 'Members', license.currentUsers, license.maxUsers, 'adding a member is refused'),
    count('projects', 'Projects', license.currentProjects, license.maxProjects, 'creating a project is refused'),
    license.maxStorageBytes === null
      ? { key: 'storage', label: 'Storage', inUse: '—', allowed: 'No ceiling', standing: null,
          note: 'Not measured against a ceiling; Storage shows what is held.' }
      : { key: 'storage', label: 'Storage',
          standing: reachStanding(license.storageBytesEstimate ?? 0, license.maxStorageBytes, 'anything that adds data is refused'),
          inUse: license.storageBytesEstimate === null ? '—' : `≈ ${bytes(license.storageBytesEstimate)}`,
          allowed: bytes(license.maxStorageBytes),
          note: 'An estimate: the last measurement plus what has landed since — the figure the storage limit checks.' },
    license.maxMonthlyEgressBytes === null
      ? { key: 'egress', label: `Data sent to clients, last ${window} days`, inUse: '—', allowed: 'No ceiling', standing: null,
          note: 'Not measured against a ceiling; Usage shows what was sent.' }
      : { key: 'egress', label: `Data sent to clients, last ${window} days`,
          standing: egressStanding(license.egressBytesInWindow ?? 0, license.maxMonthlyEgressBytes),
          inUse: license.egressBytesInWindow === null ? '—' : bytes(license.egressBytesInWindow),
          allowed: bytes(license.maxMonthlyEgressBytes),
          note: `Exports and JDBC reads over a rolling ${window} days: past the limit they are refused until older transfers leave the window.` },
  ]
}

/** The organization's licence for its owner: standing, source, limits and features. */
export function AdminLicensePanel({ license, now }: { license: LicenseSummary; now?: number }) {
  const standing = licenceStanding(license, now)
  const source = licenceSource(license.mode)
  const status = standing.readOnly
    ? standing.reason === 'suspended' ? 'Suspended · read-only' : 'Expired · read-only'
    : 'Active'
  const features = [...new Set<string>([...KNOWN_FEATURES, ...license.features])]

  return (
    <div className="admin-license" data-testid="admin-license">
      <section className="admin-stats" aria-label="License at a glance">
        <div className="admin-stat"><span className="admin-stat-value">{planLabel(license)}</span><span className="admin-stat-label">Plan</span></div>
        <div className="admin-stat"><span className="admin-stat-value" data-testid="admin-license-status">{status}</span><span className="admin-stat-label">Status</span></div>
        <div className="admin-stat">
          <span className="admin-stat-value">{license.expiresAt ? licenceMoment(license.expiresAt) : 'Never'}</span>
          <span className="admin-stat-label">Expires</span>
        </div>
      </section>

      {standing.readOnly && (
        <p className="license-callout is-read-only" data-testid="admin-license-read-only">
          {readOnlySentence(license, standing)}
        </p>
      )}
      {!standing.readOnly && standing.expiresInDays !== null && license.expiresAt && (
        <p className="license-callout is-expiring" data-testid="admin-license-expiring">
          The license expires on {licenceMoment(license.expiresAt)} ({standing.expiresInDays <= 1 ? 'within a day' : `in ${standing.expiresInDays} days`}).
          After that Aran is read-only until it is renewed.
        </p>
      )}

      <section className="license-block" aria-labelledby="admin-license-source-title" data-testid="admin-license-source">
        <h2 id="admin-license-source-title">Where it comes from</h2>
        <p><strong>{source.title}.</strong> {source.explanation}</p>
        <p className="admin-sub mono">aran.licensing.mode = {license.mode || 'not reported'}</p>
        <DocsLink href={docsUrl('run/license-configuration')} label="License configuration" />
      </section>

      <section className="license-block" aria-labelledby="admin-license-limits-title">
        <h2 id="admin-license-limits-title">What it permits</h2>
        <Table
          caption="What the license permits"
          className="license-table"
          testId="admin-license-limits"
          columns={LIMIT_COLUMNS}
          rows={limitRows(license)}
          rowKey={(row) => row.key}
          getRowTestId={(row) => `admin-license-row-${row.key}`}
          getRowAttributes={(row) => (row.standing ? { className: `is-${row.standing.tone}` } : {})}
          renderCell={{
            label: (row) => (
              <>
                <span className="admin-name">{row.label}</span>
                {row.note && <span className="admin-sub">{row.note}</span>}
              </>
            ),
            inUse: (row) => (
              <>
                {row.inUse}
                {row.standing && <span className="license-standing"> · {row.standing.words}</span>}
              </>
            ),
            allowed: (row) => row.allowed,
          }}
        />
      </section>

      <section className="license-block" aria-labelledby="admin-license-features-title">
        <h2 id="admin-license-features-title">Features</h2>
        <ul className="license-features" data-testid="admin-license-features">
          {features.map((f) => {
            const included = (license.features as string[]).includes(f)
            return (
              <li key={f} data-testid={`admin-license-feature-${f}`}>
                <span className="admin-name">{featureWords(f)}</span>
                <span className={`admin-scope${included ? '' : ' scope-down'}`}>{included ? 'Included' : 'Not included'}</span>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

function DocsLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="license-docs" href={href} target="_blank" rel="noreferrer">
      {label}
      <ExternalLink className="w-3 h-3" aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

interface DeploymentRow {
  key: string
  label: string
  value: string
  meaning: string
  settings: DeploymentSetting<unknown>[]
  docs: string
}

function deploymentRows(d: DeploymentSettings): DeploymentRow[] {
  const config = (section: string) => docsUrl('reference/configuration-reference', undefined, section)
  const taps = d.singerTaps.value
  const lambda = (n: number) => String(Number.isInteger(n) ? n : Number(n.toFixed(3)))
  const cache = d.wrapperCacheMaxBytes.value
  return [
    {
      key: 'licensing', label: 'Licensing', value: licenceSource(d.licensingMode.value).title,
      meaning: 'Where every organization’s limits come from on this deployment.',
      settings: [d.licensingMode], docs: config(CONFIGURATION_SECTIONS.licensing),
    },
    {
      key: 'cubes', label: 'Shape as cube', value: d.cubes.value ? 'On' : 'Off',
      meaning: d.cubes.value
        ? 'The cube wizard and the Cubes panel are offered on Products.'
        : 'Off by default while its first live run’s findings await a decision: the wizard and the Cubes '
          + 'panel are hidden, and a cube already built keeps serving its products.',
      settings: [d.cubes], docs: config(CONFIGURATION_SECTIONS.shapeAsCube),
    },
    {
      key: 'singer', label: 'Singer taps',
      value: taps.length === 0 ? 'None configured' : `${taps.length} configured`,
      meaning: taps.length === 0
        ? 'The Singer tap repository kind cannot be registered until whoever runs this deployment lists a tap.'
        : `A Singer tap repository can use: ${taps.map((t) => t.label).join(', ')}.`,
      settings: [d.singerTaps], docs: config(CONFIGURATION_SECTIONS.singerTaps),
    },
    {
      key: 'placement', label: 'Physical placement', value: d.placement.value ? 'On' : 'Off',
      meaning: d.placement.value
        ? `A table with both a refreshed copy and a live source is read from whichever moves fewer rows per query, `
          + `weighing a live row ${lambda(d.placementLiveLambda.value)} : ${lambda(d.placementLocalLambda.value)} against a copied one — `
          + `declared weights, not yet calibrated. A copy may serve while it is younger than `
          + `${lambda(d.placementStaleGraceFactor.value)} × its refresh interval.`
        : 'Every table with a live source is read live.',
      settings: [d.placement, d.placementLiveLambda, d.placementLocalLambda, d.placementStaleGraceFactor],
      docs: config(CONFIGURATION_SECTIONS.storageAndCaching),
    },
    {
      key: 'wrapper-cache', label: 'Wrapper-output cache', value: cache <= 0 ? 'Off' : `${bytes(cache)} budget`,
      meaning: cache <= 0
        ? 'Every query runs each wrapper over its snapshot.'
        : 'Each class’s wrapper output is kept as sorted Parquet and reused while its snapshot and wrapper are '
          + `unchanged; least recently used entries leave past the budget, and one entry may take at most a quarter of it (${bytes(Math.floor(cache / 4))}).`,
      settings: [d.wrapperCacheMaxBytes], docs: config(CONFIGURATION_SECTIONS.storageAndCaching),
    },
  ]
}

const DEPLOYMENT_COLUMNS: TableColumn<DeploymentRow>[] = [
  { key: 'label', label: 'Setting', wrap: true },
  { key: 'value', label: 'Value', mono: true },
  { key: 'settings', label: 'Set by', wrap: true },
  { key: 'docs', label: '', srLabel: 'Documentation' },
]

function shown(value: unknown): string {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.map((v) => (v as { id?: string }).id ?? String(v)).join(', ')}]`
  return String(value)
}

/** What this deployment turns on, each value with the property (and variable) that sets it. */
export function DeploymentPanel({ settings }: { settings: DeploymentSettings }) {
  return (
    <Table
      caption="What this deployment turns on"
      className="license-table"
      testId="admin-deployment-settings"
      columns={DEPLOYMENT_COLUMNS}
      rows={deploymentRows(settings)}
      rowKey={(row) => row.key}
      getRowTestId={(row) => `admin-deployment-${row.key}`}
      renderCell={{
        label: (row) => (
          <>
            <span className="admin-name">{row.label}</span>
            <span className="admin-sub">{row.meaning}</span>
          </>
        ),
        value: (row) => row.value,
        settings: (row) => row.settings.map((s) => (
          <span key={s.property} className="admin-sub mono license-setting">
            {s.property} = {shown(s.value)}{s.env ? ` · ${s.env}` : ' · configuration file only'}
          </span>
        )),
        docs: (row) => (
          // The name starts with the word the link shows (WCAG 2.5.3 Label in Name): a speech user
          // says "click Docs".
          <a className="license-docs" href={row.docs} target="_blank" rel="noreferrer" data-row-primary
            aria-label={`Docs: ${row.label} (opens in a new tab)`}>
            Docs
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
        ),
      }}
    />
  )
}
