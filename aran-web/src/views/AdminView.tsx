import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { FlaskConical, ShieldAlert } from 'lucide-react'
import { api } from '../services/api'
import { AdminLayout } from '../layouts/AdminLayout'
import { adminSectionLabel, isAdminSection, type AdminSection } from '../layouts/adminSections'
import { useAuthStore } from '../stores/authStore'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { NotFoundView } from './NotFoundView'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { Table, type TableColumn } from '../components/ui/Table'
import { isDemoUser } from '../services/demo/demoInterceptor'
import { errorMessage } from '../lib/errors'
import type {
  AdminTokenStatus,
  AdminTokenSummary,
  ComponentStatus,
  DatasetStorage,
  MemberUsage,
  StorageReport,
  SystemStatus,
  TenantMember,
  TenantOverview,
} from '../services/types'
import { formatBytes, formatCompact, formatCount, formatDate, formatMs, formatRelative } from '@/lib/format'
import { UsersPanel } from './admin/UsersPanel'
import { FilterChip, TableToolbar } from './admin/adminTable'
import {
  ADMIN_TABLE_WIDTH, byNullableNumber, byNumberDesc, byRecency, byText, tableSortProps, useAdminTable,
} from './admin/useAdminTable'
import { useAdminResource } from './admin/useAdminResource'
import { RefreshedNote, SectionHead, SectionState } from './admin/SectionState'
import { ActivityFeed } from '@/components/activity/ActivityFeed'
import { RecordedActionsText } from '@/components/activity/RecordedActions'
import { componentRole, componentsDown, describeDetails } from './admin/systemComponents'
import { AdminLicensePanel, DeploymentPanel } from './admin/licensePanels'
import { scopeLabel } from '@/lib/tokenScope'
import './admin.css'

/**
 * Tenant administration — the content of the admin area.
 *
 * The chrome is {@link AdminLayout}, which owns the whole viewport; this component picks a section
 * from the URL. `/admin/usage`, `/admin/credentials` and `/admin/activity` are real routes rather
 * than local tab state so an owner can link a colleague straight at what they are talking about,
 * and so the back button does what it looks like it does.
 *
 * **Each section owns its read** (audit J7-F11, J7-F3). They used to load together, so every
 * section waited for the slowest — a live lake scan — and one failure blanked them all: with the
 * lake down, System, the page opened to find what is down, showed only an error. Now a failure is
 * its section's own card with Retry, and the others render.
 *
 * **Owners only** (audit J7-F5). The server gates every route; the page now says so up front,
 * with who to ask, instead of showing a live form that refuses after it is used.
 */

const WINDOWS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
]

const FIGURE = { align: 'right', mono: true, num: true } as const

export default function AdminView() {
  const { section } = useParams<{ section: string }>()
  const role = useAuthStore((s) => s.activeTenant?.role)

  // An old or mistyped section is said to be one, not silently swapped for Members.
  if (!isAdminSection(section)) return <AdminUnknownSection role={role ?? null} />
  return <AdminScreen section={section} role={role ?? null} />
}

/**
 * An address under `/admin/` that names no section, inside Administration's own shell so the way
 * out and (for an owner) the sections stay on screen. No command palette here, so no hint of one.
 */
export function AdminUnknownSection({ role }: { role: 'OWNER' | 'MEMBER' | null }) {
  useDocumentTitle('Page not found · Administration · Aran')
  return (
    <AdminLayout restricted={role !== 'OWNER' || isDemoUser()}>
      <NotFoundView home={{ to: '/admin/users', label: 'Administration' }} paletteHint={false} />
    </AdminLayout>
  )
}

/** The screen for a known section and the caller's role — split out so a test can pass the role. */
export function AdminScreen({ section: active, role }: { section: AdminSection; role: 'OWNER' | 'MEMBER' | null }) {
  // Every route's tab said "Aran" (UI audit J8-F10); administration is its own shell, so it titles
  // its own sections — the workspace routes have theirs in lib/routes.ts.
  useDocumentTitle(`${adminSectionLabel(active)} · Administration · Aran`)

  // The simulation models the workspace, not the organization behind it: managing people, usage,
  // storage, credentials and the audit export have no demo scenario (the workspace's Activity page
  // and its people list do), and passing their reads through to a backend this identity cannot
  // reach showed every demo visitor a red "Could not load" (C6, UI-OD6).
  if (isDemoUser()) {
    return <AdminLayout restricted><AdminNotSimulated /></AdminLayout>
  }

  if (role !== 'OWNER') {
    return <AdminLayout restricted><NotAnOwner /></AdminLayout>
  }

  return (
    <AdminLayout>
      {active === 'users' && <UsersPanel />}
      {active === 'usage' && <UsageSection />}
      {active === 'storage' && <StorageSection />}
      {active === 'credentials' && <CredentialsSection />}
      {active === 'activity' && <ActivitySection />}
      {active === 'license' && <LicenseSection />}
      {active === 'system' && <SystemSection />}
    </AdminLayout>
  )
}

// ── not an owner ─────────────────────────────────────────────────────────

/**
 * What a member sees at `/admin/*` (audit J7-F5): who can help, and the way back. The owners are
 * read from the member list, which members may read; if that fails the panel still says what to do.
 */
function NotAnOwner() {
  const tenant = useAuthStore((s) => s.activeTenant)
  const members = useAdminResource(() => api.listTenantMembers(), [])
  return <NotAnOwnerPanel organization={tenant?.name ?? null} members={members.data} />
}

export function NotAnOwnerPanel({
  organization, members,
}: { organization: string | null; members: TenantMember[] | null }) {
  const owners = (members ?? []).filter((m) => m.role === 'OWNER')
  return (
    <section className="admin-permission" data-testid="admin-not-owner" aria-labelledby="admin-not-owner-title">
      <ShieldAlert className="admin-permission-icon" aria-hidden="true" />
      <h1 id="admin-not-owner-title">Administration is for organization owners</h1>
      <p>
        You are a member of {organization ?? 'this organization'}. Managing people, credentials and
        storage needs the owner role — ask an owner if you need something changed.
      </p>
      {owners.length > 0 && (
        <>
          <h2>Owners</h2>
          <ul>
            {owners.map((o) => (
              <li key={o.userId}>
                <span className="admin-name">{o.displayName}</span>{' '}
                <a className="admin-sub admin-link" href={`mailto:${o.email}`}>{o.email}</a>
              </li>
            ))}
          </ul>
        </>
      )}
      <Link to="/dashboard" className="admin-back">Back to workspace</Link>
    </section>
  )
}

// ── not simulated ────────────────────────────────────────────────────────

/**
 * What the demo account sees at `/admin/*` (UI Tier C6, UI-OD6): the plain statement that this part
 * of the product is not in the simulation, in the place a failure used to be — not a fabricated
 * member list and not an error. Same card as the owners-only panel, so it reads as the same kind of
 * page, and it carries the badge the workspace's top bar does.
 */
export function AdminNotSimulated() {
  return (
    <section className="admin-permission" data-testid="admin-not-simulated" aria-labelledby="admin-not-simulated-title">
      <FlaskConical className="admin-permission-icon" aria-hidden="true" />
      <h1 id="admin-not-simulated-title">Administration is not part of the simulation</h1>
      <p>
        The guided tour covers the workspace — sources, alignments, the query workbench and products.
        Managing people, usage, storage, credentials and the audit export belong to a real
        organization, so none of them is simulated here and anything shown would be invented. Sign in
        to your own Aran to see them.
      </p>
      <p>
        The workspace&rsquo;s <Link to="/activity" className="text-primary underline underline-offset-2">Activity page</Link> shows
        the scenario&rsquo;s own log.
      </p>
      <Link to="/dashboard" className="admin-back">Back to workspace</Link>
    </section>
  )
}

// ── usage ────────────────────────────────────────────────────────────────

function UsageSection() {
  const [days, setDays] = useState(30)
  const overview = useAdminResource(() => api.tenantOverview(days), [days])

  return (
    <>
      <div className="admin-section-bar">
        <SectionHead title="Usage">
          <p>
            What each member has consumed
            {overview.data ? ` since ${formatDate(overview.data.since)}` : ''}.
            Sorted by activity, not alphabetically — the question this answers is who is doing the
            expensive work.
          </p>
        </SectionHead>

        <div className="admin-window" role="group" aria-label="Reporting window">
          {WINDOWS.map((w) => (
            <button
              key={w.days}
              type="button"
              className={days === w.days ? 'is-active' : ''}
              aria-pressed={days === w.days}
              onClick={() => setDays(w.days)}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>
      <RefreshedNote refreshedAt={overview.refreshedAt} loading={overview.loading} onRefresh={overview.reload} />
      <SectionState resource={overview} what="usage" onRetry={overview.reload}>
        {(data) => <UsagePanel overview={data} />}
      </SectionState>
    </>
  )
}

// A member's name and email kept on one line pushed the figures out of the box at 1024 px.
const USAGE_COLUMNS: TableColumn<MemberUsage>[] = [
  { key: 'displayName', label: 'Member', sortValue: true, wrap: true },
  { key: 'role', label: 'Role', sortValue: true },
  { key: 'lastSeenAt', label: 'Last seen', sortValue: true },
  { key: 'events', label: 'Operations', sortValue: true, ...FIGURE },
  { key: 'rows', label: 'Rows', sortValue: true, ...FIGURE },
  { key: 'bytesOut', label: 'Egress', sortValue: true, ...FIGURE },
  { key: 'p95', label: 'p95', sortValue: true, ...FIGURE },
]

function UsagePanel({ overview }: { overview: TenantOverview }) {
  const table = useAdminTable(overview.members, {
    searchable: (m) => `${m.displayName} ${m.email}`,
    sorters: {
      displayName: byText<MemberUsage>((m) => m.displayName),
      role: byText<MemberUsage>((m) => m.role ?? ''),
      lastSeenAt: byRecency<MemberUsage>((m) => m.lastSeenAt),
      events: byNumberDesc<MemberUsage>((m) => m.events),
      rows: byNumberDesc<MemberUsage>((m) => m.rows),
      bytesOut: byNumberDesc<MemberUsage>((m) => m.bytesOut),
      p95: byNullableNumber<MemberUsage>((m) => m.p95DurationMs),
    },
    initialSort: 'events',
    // The unattributed row is real data, not a member — it never sorts in among people.
    pinLast: (m) => m.userId === null,
  })

  return (
    <>
      <section className="admin-stats">
        <Stat label="Members" value={formatCount(overview.memberCount)} />
        <Stat label="Active tokens" value={formatCount(overview.activeTokenCount)} />
        <Stat label="Operations" value={formatCount(overview.totalEvents)} />
        <Stat label="Rows returned" value={formatCompact(overview.totalRows)} />
        {/* Three figures, not one "data moved": uploads, egress and lake writes cost
            different things, and summing them makes the total mean nothing. */}
        <Stat label="Ingress" value={formatBytes(overview.totalBytesIn)} />
        <Stat label="Egress" value={formatBytes(overview.totalBytesOut)} />
        <Stat label="Written to lake" value={formatBytes(overview.totalBytesStored)} />
      </section>

      <TableToolbar state={table} placeholder="Search member" noun="row" />

      <Table
        caption="What each member has consumed"
        className={ADMIN_TABLE_WIDTH}
        columns={USAGE_COLUMNS}
        rows={table.rows}
        rowKey={(m) => m.userId ?? 'unattributed'}
        {...tableSortProps(table)}
        // The unattributed row is real data, not a member — styled apart so it is never mistaken
        // for a person who has been very busy.
        getRowAttributes={(m) => (m.userId === null ? { className: 'is-system' } : {})}
        empty={table.query ? 'Nobody matches.' : 'No members yet.'}
        renderCell={{
          displayName: (m) => (
            <>
              {/* A member row is a starting point, not a dead end: the name opens what they did, and
                  a link that says so opens the credentials they hold. A name that opened tokens
                  surprised the person who clicked it. */}
              {m.userId === null ? (
                <span className="admin-name">{m.displayName}</span>
              ) : (
                <Link className="admin-name admin-link" to={`/admin/activity?actor=${m.userId}`} data-row-primary>
                  {m.displayName}
                </Link>
              )}
              {m.email && <span className="admin-sub">{m.email}</span>}
              {m.userId !== null && (
                <Link className="admin-sub admin-link" to={`/admin/credentials?user=${m.userId}`} aria-label={`Tokens of ${m.displayName}`}>
                  Tokens
                </Link>
              )}
            </>
          ),
          role: (m) => (m.role ? <span className={`admin-role role-${m.role.toLowerCase()}`}>{m.role}</span> : '—'),
          lastSeenAt: (m) => (m.userId === null ? '—' : formatRelative(m.lastSeenAt)),
          events: (m) => formatCount(m.events),
          rows: (m) => formatCompact(m.rows),
          bytesOut: (m) => formatBytes(m.bytesOut),
          p95: (m) => (m.p95DurationMs === null ? '—' : formatMs(m.p95DurationMs)),
        }}
      />
    </>
  )
}

// ── storage ──────────────────────────────────────────────────────────────

function StorageSection() {
  const storage = useAdminResource(() => api.adminStorage(), [])
  return (
    <>
      <SectionHead title="Storage">
        <p>
          What this organization is holding, read live. Deduplicated is what actually occupies the
          bucket — snapshots are content-addressed, so the same bytes uploaded twice are stored
          once and only the first figure counts them twice.
        </p>
      </SectionHead>
      <RefreshedNote refreshedAt={storage.refreshedAt} loading={storage.loading} onRefresh={storage.reload} />
      <SectionState
        resource={storage}
        what="storage"
        onRetry={storage.reload}
        hint={
          <>
            Storage is read live from the lake, so this section cannot load while the lake is not
            answering. <Link className="admin-link" to="/admin/system">System</Link> shows whether
            it is down. This is not the same as storing nothing.
          </>
        }
      >
        {(data) => <StoragePanel report={data} />}
      </SectionState>
    </>
  )
}

function StoragePanel({ report }: { report: StorageReport }) {
  const growth = report.baselinePhysicalBytes === null
    ? null
    : report.physicalBytes - report.baselinePhysicalBytes

  return (
    <>
      <section className="admin-stats">
        <Stat label="Stored (deduplicated)" value={formatBytes(report.physicalBytes)} />
        <Stat label="Stored (logical)" value={formatBytes(report.logicalBytes)} />
        <Stat label="Snapshots" value={formatCount(report.snapshotCount)} />
        <Stat
          label={growth === null ? 'Growth' : `Growth since ${formatDate(report.baselineMeasuredAt!)}`}
          value={growth === null ? 'not yet measured' : `${growth >= 0 ? '+' : '−'}${formatBytes(Math.abs(growth))}`}
        />
        <Stat label="Reclaimable" value={reclaimable(report)} />
      </section>

      <p className="admin-note">
        {report.unreferenced.known ? (
          <>
            {formatCount(report.unreferenced.snapshots)} snapshot
            {report.unreferenced.snapshots === 1 ? '' : 's'} are referenced by no dataset, data
            product or schema fingerprint — every product refresh writes a new file and keeps
            the old one. Nothing here deletes them yet.
            {!report.unreferenced.complete && (
              <> This is a lower bound: the scan stopped after {formatCount(report.unreferenced.scanned)} snapshots.</>
            )}
          </>
        ) : (
          <>Reclaimable space could not be measured — the lake did not answer. This is not the
          same as having nothing to reclaim.</>
        )}
      </p>

      <DatasetTable report={report} />
    </>
  )
}

const STORAGE_COLUMNS: TableColumn<DatasetStorage>[] = [
  { key: 'datasetId', label: 'Dataset', sortValue: true },
  { key: 'snapshotCount', label: 'Snapshots', sortValue: true, ...FIGURE },
  { key: 'logicalBytes', label: 'Size', sortValue: true, ...FIGURE },
]

function DatasetTable({ report }: { report: StorageReport }) {
  const table = useAdminTable(report.datasets, {
    searchable: (d) => d.datasetId,
    sorters: {
      logicalBytes: byNumberDesc<DatasetStorage>((d) => d.logicalBytes),
      snapshotCount: byNumberDesc<DatasetStorage>((d) => d.snapshotCount),
      datasetId: byText<DatasetStorage>((d) => d.datasetId),
    },
    initialSort: 'logicalBytes',
  })

  return (
    <>
      <TableToolbar state={table} placeholder="Search dataset id" noun="dataset">
        {report.datasetsTruncated && (
          <span className="admin-truncated">largest only — </span>
        )}
      </TableToolbar>

      <Table
        caption="What each dataset holds"
        className={ADMIN_TABLE_WIDTH}
        columns={STORAGE_COLUMNS}
        rows={table.rows}
        rowKey={(d) => d.datasetId}
        {...tableSortProps(table)}
        empty={table.query ? 'No datasets match.' : 'Nothing stored yet.'}
        renderCell={{
          datasetId: (d) => <span className="admin-name mono">{d.datasetId}</span>,
          snapshotCount: (d) => formatCount(d.snapshotCount),
          logicalBytes: (d) => formatBytes(d.logicalBytes),
        }}
      />
    </>
  )
}

/** "Unknown" and "none" are different answers and must not share a rendering. */
function reclaimable(report: StorageReport): string {
  if (!report.unreferenced.known) return 'unknown'
  if (report.unreferenced.bytes === 0) return 'none'
  return `${report.unreferenced.complete ? '' : '≥ '}${formatBytes(report.unreferenced.bytes)}`
}

// ── credentials ──────────────────────────────────────────────────────────

const TOKEN_STATUS_LABEL: Record<AdminTokenStatus, string> = {
  active: 'active',
  expired: 'expired',
  revoked: 'revoked',
  owner_removed: 'holder removed',
}

/** The server's word when it sent one; a pre-status payload is read conservatively, never as live. */
function tokenStatus(t: AdminTokenSummary): AdminTokenStatus | 'unknown' {
  if (t.status) return t.status
  return t.revoked ? 'revoked' : 'unknown'
}

/** A token that still works, or one the server gave no status for — never shown as dead. */
function isLive(status: AdminTokenStatus | 'unknown'): boolean {
  return status === 'active' || status === 'unknown'
}

// At 1024 px the section's box is 724 px: kept on one line, a token's name, an owner's name,
// "holder removed" and the two dates pushed every row's Revoke out of it.
const TOKEN_COLUMNS: TableColumn<AdminTokenSummary>[] = [
  { key: 'name', label: 'Token', sortValue: true, wrap: true },
  { key: 'ownerName', label: 'Owner', sortValue: true, wrap: true },
  // "Full access" may wrap: the box is spent so every row's Revoke stays in view at 1024 px.
  { key: 'scope', label: 'Scope', sortValue: true, wrap: true },
  { key: 'status', label: 'Status', sortValue: true, wrap: true },
  { key: 'lastUsedAt', label: 'Last used', sortValue: true, wrap: true },
  { key: 'expiresAt', label: 'Expires', sortValue: true, wrap: true },
  { key: 'actions', label: '', srLabel: 'Actions', align: 'right' },
]

function CredentialsSection() {
  const tokens = useAdminResource(() => api.adminTokens(), [])
  return (
    <>
      <SectionHead title="Credentials">
        <p>
          Every API token in this organization. Aran stores a hash and the visible prefix — the secret
          itself cannot be shown again by anyone, including you. Revoking a token here stops it
          at once and is recorded in Activity; removing a member revokes all of theirs.
        </p>
      </SectionHead>
      <RefreshedNote refreshedAt={tokens.refreshedAt} loading={tokens.loading} onRefresh={tokens.reload} />
      <SectionState resource={tokens} what="API tokens" onRetry={tokens.reload}>
        {(data) => <CredentialsPanel tokens={data} onChanged={tokens.reload} />}
      </SectionState>
    </>
  )
}

/**
 * The tokens and their revoke. Exported for the render test: a token's status comes from the
 * server, never inferred.
 */
export function CredentialsPanel({ tokens, onChanged }: { tokens: AdminTokenSummary[]; onChanged: () => void }) {
  const [params, setParams] = useSearchParams()
  const userFilter = params.get('user')
  const [revoking, setRevoking] = useState<AdminTokenSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  const scoped = userFilter ? tokens.filter((t) => t.userId === userFilter) : tokens
  const table = useAdminTable(scoped, {
    searchable: (t) => `${t.name} ${t.ownerName} ${t.prefix}`,
    sorters: {
      name: byText<AdminTokenSummary>((t) => t.name),
      ownerName: byText<AdminTokenSummary>((t) => t.ownerName),
      scope: byText<AdminTokenSummary>((t) => t.scope),
      status: byText<AdminTokenSummary>((t) => tokenStatus(t)),
      lastUsedAt: byRecency<AdminTokenSummary>((t) => t.lastUsedAt),
      expiresAt: byRecency<AdminTokenSummary>((t) => t.expiresAt),
    },
    initialSort: 'lastUsedAt',
  })
  const filterName = tokens.find((t) => t.userId === userFilter)?.ownerName ?? 'one member'

  const revoke = async () => {
    if (!revoking) return
    setBusy(true)
    setRevokeError(null)
    try {
      await api.revokeTenantToken(revoking.id)
      setRevoking(null)
      onChanged()
    } catch (e) {
      setRevokeError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <TableToolbar state={table} placeholder="Search token, owner or prefix" noun="token">
        {userFilter && (
          <FilterChip label={filterName} onClear={() => setParams({}, { replace: true })} />
        )}
      </TableToolbar>

      <Table
        caption="Every API token in this organization"
        className={ADMIN_TABLE_WIDTH}
        columns={TOKEN_COLUMNS}
        rows={table.rows}
        rowKey={(t) => t.id}
        {...tableSortProps(table)}
        getRowTestId={(t) => `admin-token-${t.id}`}
        getRowAttributes={(t) => (isLive(tokenStatus(t)) ? {} : { className: 'is-revoked' })}
        empty={table.query || userFilter ? 'No tokens match.' : 'No tokens have been created.'}
        renderCell={{
          name: (t) => (
            <>
              <span className="admin-name">{t.name}</span>
              <span className="admin-sub mono">{t.prefix}…</span>
            </>
          ),
          ownerName: (t) => t.ownerName,
          scope: (t) => <span className={`admin-scope scope-${t.scope.toLowerCase()}`}>{scopeLabel(t.scope)}</span>,
          status: (t) => {
            const status = tokenStatus(t)
            return (
              <span className={`admin-token-status status-${status} admin-keep`}>
                {status === 'unknown' ? 'unknown' : TOKEN_STATUS_LABEL[status]}
              </span>
            )
          },
          lastUsedAt: (t) => formatRelative(t.lastUsedAt),
          expiresAt: (t) => (t.expiresAt ? formatDate(t.expiresAt) : 'never'),
          actions: (t) => (
            <div className="admin-row-actions admin-keep">
              {tokenStatus(t) !== 'revoked' && (
                <button
                  type="button"
                  className="admin-text-action is-destructive"
                  onClick={() => { setRevokeError(null); setRevoking(t) }}
                  aria-label={`Revoke token ${t.name} held by ${t.ownerName}`}
                >
                  Revoke
                </button>
              )}
            </div>
          ),
        }}
      />

      {revoking && (
        <ConfirmDialog
          open
          title={`Revoke “${revoking.name}”?`}
          consequences={[
            `${revoking.ownerName}’s token ${revoking.prefix}… stops working immediately — any script, notebook or JDBC client using it fails its next request.`,
            revoking.lastUsedAt
              ? `It was last used ${formatRelative(revoking.lastUsedAt)}.`
              : 'It has never been used.',
            'This cannot be undone; they can create a new token themselves.',
            'The revocation is recorded in Activity.',
          ]}
          confirmLabel="Revoke token"
          busy={busy}
          error={revokeError}
          onConfirm={() => void revoke()}
          onCancel={() => setRevoking(null)}
          testId="admin-token-revoke"
        />
      )}
    </>
  )
}

// ── activity ─────────────────────────────────────────────────────────────

function ActivitySection() {
  // The same feed the workspace's Activity page renders (C5): an owner reads the whole organization's
  // lines here, each as a sentence, filterable and paged — one implementation of what a line says.
  return (
    <>
      <ActivityHeader />
      <ActivityFeed />
    </>
  )
}

/**
 * Audit J7-F1: the log was described as governance while recording five actions, so a missing
 * line read as "nobody did it". The header now says exactly what is recorded — the list is pinned
 * against the server's writers by `auditActions.test.ts` — and what is not yet.
 */
export function ActivityHeader() {
  return (
    <SectionHead title="Activity">
      <p className="admin-recorded" data-testid="admin-activity-recorded">
        <RecordedActionsText />
      </p>
    </SectionHead>
  )
}

// ── license (audit J7-F12) ────────────────────────────────────────────

/**
 * What the organization's licence permits, where it comes from, and how close each limit is —
 * read-only: a licence is changed by whoever issues it, never from here.
 */
function LicenseSection() {
  const tenantId = useAuthStore((s) => s.activeTenant?.tenantId ?? null)
  const license = useAdminResource(
    () => (tenantId ? api.getLicense(tenantId) : Promise.reject(new Error('No organization is selected.'))),
    [tenantId],
  )
  return (
    <>
      <SectionHead title="License">
        <p>
          What your organization’s license permits, where its limits come from, and how close you are
          to each — before one refuses something. Nothing here changes the license.
        </p>
      </SectionHead>
      <RefreshedNote refreshedAt={license.refreshedAt} loading={license.loading} onRefresh={license.reload} />
      <SectionState resource={license} what="the license" onRetry={license.reload}>
        {(data) => <AdminLicensePanel license={data} />}
      </SectionState>
    </>
  )
}

// ── system ───────────────────────────────────────────────────────────────

function SystemSection() {
  const system = useAdminResource(() => api.adminSystem(), [])
  // Its own read (J7-F11): the deployment's settings are configuration and answer even when a
  // health probe is slow or a dependency is down.
  const deployment = useAdminResource(() => api.adminDeployment(), [])
  return (
    <>
      <SectionHead title="System">
        <p>
          This deployment and the services it depends on. Everything here is meant to be pasted
          into a bug report — a version, a commit and the component states turn "it doesn't work"
          into something someone can act on.
        </p>
      </SectionHead>
      <RefreshedNote refreshedAt={system.refreshedAt} loading={system.loading} onRefresh={system.reload} />
      <SectionState
        resource={system}
        what="system status"
        onRetry={system.reload}
        hint="The status read goes to Aran itself, so this usually means Aran is restarting or overloaded, not that a dependency is down."
      >
        {(data) => <SystemPanel status={data} />}
      </SectionState>

      {/* What this deployment turns on (UI audit J7-F15) — the audit id stays out of the page. */}
      <section className="license-block admin-deployment" aria-labelledby="admin-deployment-title" data-testid="admin-deployment">
        <h2 id="admin-deployment-title">Deployment</h2>
        <p className="admin-note">
          What this deployment turns on. Each value is configuration fixed when Aran starts: changing
          one means changing the setting shown beside it and restarting Aran.
        </p>
        <SectionState resource={deployment} what="the deployment’s settings" onRetry={deployment.reload}>
          {(data) => <DeploymentPanel settings={data} />}
        </SectionState>
      </section>
    </>
  )
}

/** In the server's order, not-UP first: the reason to open this page is to find what is wrong. */
const COMPONENT_COLUMNS: TableColumn<ComponentStatus>[] = [
  { key: 'name', label: 'Component' },
  { key: 'status', label: 'Status' },
  // An error, a URL and a database name in one line: it wraps rather than widen the table.
  { key: 'details', label: 'Detail', wrap: true },
]

/** Exported for the render test: a DOWN service gets a card that says what stops working. */
export function SystemPanel({ status }: { status: SystemStatus }) {
  const down = componentsDown(status.components)
  return (
    <>
      <section className="admin-stats">
        <Stat label="Version" value={status.version} />
        <Stat label="Commit" value={status.commit ?? '—'} />
        <Stat label="Overall" value={status.status} />
        <Stat label="Components" value={String(status.components.length)} />
      </section>

      {down.length > 0 && (
        <section className="admin-down-list" aria-label="Services that are not up" data-testid="admin-system-down">
          {down.map((c) => {
            const role = componentRole(c.name)
            return (
              <article key={c.name} className="admin-down-card" data-testid={`admin-system-down-${c.name}`}>
                <h2>
                  {role.label} is {c.status}
                </h2>
                <p>{role.impact}</p>
                <p className="admin-sub mono">{c.name}: {describeDetails(c.details)}</p>
              </article>
            )
          })}
        </section>
      )}

      <p className="admin-note">
        A component is UP only when its health route answers with a 2xx status. Any other status,
        a timeout or a refused connection is DOWN, and the Detail column shows the status code or
        the error. Profiling and query execution degrade independently, so one DOWN row does not
        mean Aran is unusable.
      </p>

      <Table
        caption="The services this deployment depends on"
        className={ADMIN_TABLE_WIDTH}
        columns={COMPONENT_COLUMNS}
        rows={status.components}
        rowKey={(c) => c.name}
        getRowAttributes={(c) => (c.status === 'UP' ? {} : { className: 'is-degraded' })}
        empty="No components reported."
        renderCell={{
          name: (c) => (
            <>
              <span className="admin-name">{c.name}</span>
              <span className="admin-sub">{componentRole(c.name).label}</span>
            </>
          ),
          // Neutral when UP. Amber means authority on this screen — an UP row wearing it would
          // compete with an OWNER badge for the same glance.
          status: (c) => <span className={`admin-scope${c.status === 'UP' ? '' : ' scope-down'}`}>{c.status}</span>,
          details: (c) => <span className="admin-sub mono">{describeDetails(c.details)}</span>,
        }}
      />
    </>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="admin-stat">
      <span className="admin-stat-value">{value}</span>
      <span className="admin-stat-label">{label}</span>
    </div>
  )
}
