import { useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react'
import { api } from '@/services/api'
import { errorMessage } from '@/lib/errors'
import {
  describeMemberCreateFailure, memberCreateNeedsRelist, normaliseEmail, resetAfterLostPasswordCopy, stoppedWaiting,
  type MemberCreateOutcome,
} from '@/lib/memberCreateOutcome'
import { formatDate, formatInstantTitle, formatRelative } from '@/lib/format'
import { useAuthStore } from '@/stores/authStore'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Table, type TableColumn } from '@/components/ui/Table'
import { LiveStatus } from '@/components/LiveStatus'
import type { CreatedTenantMember, RemovedTenantMember, TenantMember } from '@/services/types'
import { TableToolbar } from './adminTable'
import { ADMIN_TABLE_WIDTH, byRecency, byText, tableSortProps, useAdminTable } from './useAdminTable'
import { type ResourceState, useAdminResource } from './useAdminResource'
import { SectionHead, SectionState } from './SectionState'
import {
  RECORDED, type ConfirmCopy, type MemberRole, invitationText, isOnlyOwner, removalSummary, removeMemberCopy,
  resetPasswordCopy, roleChangeCopy,
} from './memberActions'

/**
 * The people who can sign in to this organization.
 *
 * **The one section of the admin area that writes members.** Usage, Storage and Activity are
 * read-only by construction — a screen that can edit the history it displays has lost the property
 * that made the history worth keeping. That argument covers records of what happened; it does not
 * cover the accounts themselves, and applying it to users was a mistake that left the admin area
 * able to show that Marta ran 967 queries while sending you elsewhere to reset her password.
 *
 * **Nothing here commits on a single gesture** (audit J7-F4, J7-F16). A role select only proposes
 * the change; reset and remove open a confirmation that names what they do. The owner's own row is
 * marked and cannot remove itself; the only owner cannot be demoted, and the control says so
 * before the server has to.
 *
 * The temporary password is the design constraint, as with API tokens: it exists exactly once, in
 * the response that created it. It gets a panel that stays until dismissed rather than a toast,
 * because a toast that auto-hides while someone is switching windows loses the credential. Unlike
 * a token it is recoverable — reset mints another — which is why the copy is a reassurance rather
 * than a warning. A removal's result gets the same treatment when it hands the owner projects:
 * that is something to act on, not a notification to miss.
 */

const ROLE_HINTS: Record<MemberRole, string> = {
  MEMBER: 'Can work in the organization. Cannot manage members.',
  OWNER: 'Everything a member can, plus managing members and seeing this area.',
}

export type Pending =
  | { kind: 'role'; user: TenantMember; next: MemberRole }
  | { kind: 'reset'; user: TenantMember }
  /** The Reset password a create-that-landed-late notice offers: the same act, said for its reason. */
  | { kind: 'reset-lost'; user: TenantMember }
  | { kind: 'remove'; user: TenantMember }

/** What the panel above the table shows after a create, a reinstatement or a reset. */
interface Handover {
  created: CreatedTenantMember
  reset: boolean
}

/** What the panel above the table shows after a removal. */
interface Removal {
  name: string
  result: RemovedTenantMember
}

const ROLE_FILTERS = [
  { value: '', label: 'All roles' },
  { value: 'OWNER', label: 'Owners' },
  { value: 'MEMBER', label: 'Members' },
] as const

// At 1024 px the section's box is 724 px: kept on one line, a name, an email and the two dates
// pushed every row's actions out of it.
const MEMBER_COLUMNS: TableColumn<TenantMember>[] = [
  { key: 'displayName', label: 'Name', sortValue: true, wrap: true },
  { key: 'email', label: 'Email', sortValue: true, wrap: true },
  { key: 'role', label: 'Role', sortValue: true },
  { key: 'lastSeenAt', label: 'Last active', sortValue: true, wrap: true },
  { key: 'joinedAt', label: 'Joined', sortValue: true, wrap: true },
  { key: 'actions', label: '', srLabel: 'Actions', align: 'right' },
]

export function UsersPanel() {
  const me = useAuthStore((s) => s.me)
  const tenant = useAuthStore((s) => s.activeTenant)
  const loadMe = useAuthStore((s) => s.loadMe)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const roleFilter = params.get('role') ?? ''

  // Its own read, like every other admin section (J7-F11): a failure is a card with Retry, and a
  // refresh that fails keeps the table and says it is from the earlier read.
  const members = useAdminResource(() => api.listTenantMembers(), [])
  const [formError, setFormError] = useState('')
  // A create that did not answer "created" for a person who is in the list (J7-F7, V86 — A3's
  // notice, re-ported onto this panel).
  const [memberNotice, setMemberNotice] = useState<Exclude<MemberCreateOutcome, { kind: 'failed' }> | null>(null)
  // Emails whose create this page stopped waiting for, and when the earliest such attempt began.
  // Only these may be described as "finished after the page stopped waiting": any other conflict
  // is a person who is simply a member already.
  const timedOutAttempts = useRef(new Map<string, number>())
  const [handover, setHandover] = useState<Handover | null>(null)
  const [removal, setRemoval] = useState<Removal | null>(null)

  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [role, setRole] = useState<MemberRole>('MEMBER')
  const [creating, setCreating] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreating(true)
    setMemberNotice(null)
    const startedAt = Date.now()
    const wanted = normaliseEmail(email)
    try {
      setHandover({ created: await api.createTenantMember({ email, displayName, role }), reset: false })
      timedOutAttempts.current.delete(wanted)
      setRemoval(null)
      setEmail('')
      setDisplayName('')
      setRole('MEMBER')
      setFormError('')
      members.reload()
    } catch (err) {
      if (stoppedWaiting(err) && !timedOutAttempts.current.has(wanted)) {
        timedOutAttempts.current.set(wanted, startedAt)
      }
      // With Keycloak cold a create can outlive the page's deadline having provisioned the account:
      // re-read the members and say whether this person is one now. Whether the page may say its
      // own attempt added them is decided from what it knows timed out, not from the conflict
      // alone. A failed re-read claims nothing.
      const membersNow = memberCreateNeedsRelist(err) ? await api.listTenantMembers().catch(() => null) : null
      if (membersNow) members.replace(membersNow)
      const outcome = describeMemberCreateFailure(err, email, membersNow, timedOutAttempts.current, startedAt)
      if (outcome.kind === 'failed') {
        setFormError(outcome.message)
      } else {
        setMemberNotice(outcome)
        setFormError('')
      }
    } finally {
      setCreating(false)
    }
  }

  const confirmPending = async () => {
    if (!pending) return
    setActing(true)
    setActionError(null)
    try {
      if (pending.kind === 'role') {
        await api.changeTenantMemberRole(pending.user.userId, pending.next)
        if (pending.user.userId === me?.userId && pending.next !== 'OWNER') {
          // Self-demotion: the admin area is no longer this person's, and the workspace nav must
          // stop offering it — reload who they are before leaving (audit J7-F4).
          setPending(null)
          await loadMe()
          navigate('/dashboard', { replace: true })
          return
        }
      } else if (pending.kind === 'reset' || pending.kind === 'reset-lost') {
        setHandover({ created: await api.resetTenantMemberPassword(pending.user.userId), reset: true })
        if (pending.kind === 'reset-lost') {
          // The lost one-time password has been replaced: a later conflict for this email is no
          // longer about a password that never arrived.
          timedOutAttempts.current.delete(normaliseEmail(pending.user.email))
        }
        setMemberNotice(null)
      } else {
        const result = await api.removeTenantMember(pending.user.userId)
        setRemoval({ name: pending.user.displayName, result })
      }
      setPending(null)
      members.reload()
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setActing(false)
    }
  }

  const copy: ConfirmCopy | null = pending === null ? null
    : pending.kind === 'role' ? roleChangeCopy(pending.user, pending.next, pending.user.userId === me?.userId)
      : pending.kind === 'reset' ? resetPasswordCopy(pending.user)
        : pending.kind === 'reset-lost' ? lostPasswordResetCopy(pending.user)
          : removeMemberCopy(pending.user, tenant?.name ?? null)

  const propose = (next: Pending) => {
    setActionError(null)
    setPending(next)
  }

  return (
    <>
      <SectionHead title="Members">
        <p>
          Everyone who can sign in to this organization. Accounts are created, reset and removed
          here — there is no separate identity console to open.
        </p>
      </SectionHead>

      {formError && <p className="admin-error" role="alert">{formError}</p>}

      {handover && (
        <HandoverPanel
          handover={handover}
          organization={tenant?.name ?? null}
          onDismiss={() => setHandover(null)}
        />
      )}

      {removal && <RemovalPanel removal={removal} onDismiss={() => setRemoval(null)} />}

      <MemberCreateNotice
        outcome={memberNotice}
        onReset={(member) => propose({ kind: 'reset-lost', user: member })}
        onDismiss={() => setMemberNotice(null)}
      />

      <form className="admin-form" onSubmit={create}>
        <span className="admin-form-label">Add someone</span>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="colleague@example.org"
          aria-label="Email"
        />
        <input
          type="text"
          required
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          placeholder="Full name"
          aria-label="Full name"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as MemberRole)}
          aria-label="Role"
          title={ROLE_HINTS[role]}
        >
          <option value="MEMBER">Member</option>
          <option value="OWNER">Owner</option>
        </select>
        <button type="submit" disabled={creating}>{creating ? 'Creating…' : 'Create'}</button>
        <p className="admin-form-note">
          Someone you removed can be added again with the same email: their account comes back with a
          new temporary password, without the tokens and project access the removal took away.
          Someone new sees no project until they are added to one.
        </p>
      </form>

      <UsersSection
        resource={members}
        onRetry={members.reload}
        meId={me?.userId ?? null}
        roleFilter={roleFilter}
        onRoleFilter={(value) => setParams(value ? { role: value } : {}, { replace: true })}
        onPropose={propose}
      />

      {copy && (
        <ConfirmDialog
          open
          title={copy.title}
          consequences={copy.consequences}
          confirmLabel={copy.confirmLabel}
          tone={copy.tone}
          busy={acting}
          error={actionError}
          onConfirm={() => void confirmPending()}
          onCancel={() => setPending(null)}
          testId="admin-member-confirm"
        />
      )}
    </>
  )
}

/**
 * The member list, in the state its read is in. Exported for the render tests: a failed read is a
 * card with Retry, like every other admin section's, never an error line with no way back; and the
 * "(you)" mark, the disabled self-removal and the only-owner lock are what stops an owner locking
 * themselves or the tenant out.
 */
export function UsersSection({
  resource, onRetry, meId, roleFilter, onRoleFilter, onPropose,
}: {
  resource: ResourceState<TenantMember[]>
  onRetry: () => void
  meId: string | null
  roleFilter: string
  onRoleFilter: (value: string) => void
  onPropose: (p: Pending) => void
}) {
  return (
    <SectionState resource={resource} what="the organization’s members" onRetry={onRetry}>
      {(users) => (
        <MembersTable
          users={users}
          meId={meId}
          roleFilter={roleFilter}
          onRoleFilter={onRoleFilter}
          onPropose={onPropose}
        />
      )}
    </SectionState>
  )
}

function MembersTable({
  users, meId, roleFilter, onRoleFilter, onPropose,
}: {
  users: TenantMember[]
  meId: string | null
  roleFilter: string
  onRoleFilter: (value: string) => void
  onPropose: (p: Pending) => void
}) {
  const visible = roleFilter ? users.filter((u) => u.role === roleFilter) : users
  const table = useAdminTable(visible, {
    searchable: (u) => `${u.displayName} ${u.email}`,
    sorters: {
      displayName: byText<TenantMember>((u) => u.displayName),
      email: byText<TenantMember>((u) => u.email),
      role: byText<TenantMember>((u) => u.role),
      joinedAt: byRecency<TenantMember>((u) => u.joinedAt),
      lastSeenAt: byRecency<TenantMember>((u) => u.lastSeenAt ?? null),
    },
    initialSort: 'displayName',
  })

  return (
    <>
      <TableToolbar state={table} placeholder="Search name or email" noun="user">
        <select
          className="admin-inline-select admin-role-filter"
          value={roleFilter}
          aria-label="Filter by role"
          onChange={(e) => onRoleFilter(e.target.value)}
        >
          {ROLE_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </TableToolbar>

      <Table
        caption="The organization’s members"
        className={ADMIN_TABLE_WIDTH}
        columns={MEMBER_COLUMNS}
        rows={table.rows}
        rowKey={(u) => u.userId}
        {...tableSortProps(table)}
        getRowTestId={(u) => `admin-member-${u.email}`}
        empty={table.query ? `Nobody matches "${table.query}".`
          : roleFilter ? 'Nobody has that role.' : 'Nobody yet — add someone above.'}
        renderCell={{
          displayName: (u) => (
            <>
              <span className="admin-name">{u.displayName}</span>
              {u.userId === meId && <span className="admin-you"> (you)</span>}
            </>
          ),
          email: (u) => <span className="admin-sub">{u.email}</span>,
          role: (u) => {
            const onlyOwner = isOnlyOwner(u, users)
            // The select proposes; the confirmation commits (J7-F4). Its value stays the stored role
            // until then, so cancelling puts it back by itself.
            return (
              <select
                className="admin-inline-select"
                value={u.role}
                disabled={onlyOwner}
                onChange={(e) => onPropose({ kind: 'role', user: u, next: e.target.value as MemberRole })}
                aria-label={`Role for ${u.displayName}`}
                title={onlyOwner ? 'The only owner cannot be demoted — make someone else an owner first.' : ROLE_HINTS[u.role]}
              >
                <option value="MEMBER">Member</option>
                <option value="OWNER">Owner</option>
              </select>
            )
          },
          lastSeenAt: (u) => (
            <span title={u.lastSeenAt ? formatInstantTitle(u.lastSeenAt) : undefined}>
              {formatRelative(u.lastSeenAt ?? null)}
            </span>
          ),
          // An absolute date, not "9 d ago". formatRelative falls back to a date past a month, which
          // mixes both forms in one column and makes it impossible to scan — and joining is an event
          // you reference by date anyway, unlike "last active", where recency is the whole question.
          // Exact timestamp on hover.
          joinedAt: (u) => <span title={formatInstantTitle(u.joinedAt)}>{formatDate(u.joinedAt)}</span>,
          actions: (u) => {
            const isSelf = u.userId === meId
            return (
              <div className="admin-row-actions">
                <button
                  type="button"
                  onClick={() => onPropose({ kind: 'reset', user: u })}
                  disabled={isSelf}
                  title={isSelf ? 'Change your own password from the account menu' : 'Reset password'}
                  aria-label={`Reset password for ${u.displayName}`}
                >
                  <KeyRound className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  className="is-destructive"
                  onClick={() => onPropose({ kind: 'remove', user: u })}
                  disabled={isSelf}
                  title={isSelf ? 'You cannot remove yourself — ask another owner' : 'Remove from organization'}
                  aria-label={`Remove ${u.displayName}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )
          },
        }}
      />
    </>
  )
}

/**
 * After a create, a reset or a reinstatement: what to hand over, shown until dismissed. A
 * reinstatement carries a new password too (UI-OD9), so it is the same panel under its own title.
 * Exported for the render test.
 */
export function HandoverPanel({
  handover, organization, onDismiss,
}: { handover: Handover; organization: string | null; onDismiss: () => void }) {
  const { created, reset } = handover
  const reinstated = created.reinstated === true
  const [copied, setCopied] = useState<'password' | 'invitation' | null>(null)

  const copy = async (what: 'password' | 'invitation', text: string) => {
    await navigator.clipboard.writeText(text)
    setCopied(what)
    setTimeout(() => setCopied(null), 2000)
  }

  const password = created.temporaryPassword
  const invitation = invitationText({
    url: typeof window === 'undefined' ? '' : window.location.origin,
    email: created.member.email,
    password,
    organization,
    reset,
    reinstated,
  })

  return (
    <div
      className="admin-secret"
      role="status"
      data-testid={reinstated ? 'admin-reinstated' : 'admin-temporary-password'}
    >
      <div>
        <p className="admin-secret-label">
          {reinstated
            ? `Access restored for ${created.member.displayName} — temporary password`
            : `Temporary password for ${created.member.displayName}`}
        </p>
        <code>{password}</code>
        <p className="admin-secret-note">
          {reinstated
            ? 'Their account is back with this new password — the one they had no longer works. '
              + 'Their earlier API tokens stay revoked, and they see no project until you add them to one. '
            : ''}
          Shown once. They will be asked to change it at their next sign-in — and if it is lost,
          reset mints a new one, so this is recoverable.
        </p>
      </div>
      <div className="admin-secret-actions">
        <button type="button" onClick={() => void copy('invitation', invitation)}>
          {copied === 'invitation' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied === 'invitation' ? 'Copied' : reset || reinstated ? 'Copy sign-in details' : 'Copy invitation'}</span>
        </button>
        <button type="button" onClick={() => void copy('password', password)}>
          {copied === 'password' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied === 'password' ? 'Copied' : 'Copy password'}</span>
        </button>
        <button type="button" className="is-quiet" onClick={onDismiss}>
          I have saved it
        </button>
      </div>
    </div>
  )
}

/**
 * After a removal: what it took away, and — when it handed projects over so none was left
 * unreachable — which ones are now the owner's to look after. Exported for the render test.
 */
export function RemovalPanel({ removal, onDismiss }: { removal: Removal; onDismiss: () => void }) {
  const { headline, handedOver } = removalSummary(removal.name, removal.result)
  return (
    <div className="admin-secret" role="status" data-testid="admin-member-removed">
      <div>
        <p className="admin-secret-label">{headline}</p>
        {handedOver && <p className="admin-secret-note">{handedOver}</p>}
      </div>
      <div className="admin-secret-actions">
        <button type="button" className="is-quiet" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  )
}

/** The confirmation in front of the Reset password a landed-late notice offers (lib/memberCreateOutcome). */
function lostPasswordResetCopy(member: TenantMember): ConfirmCopy {
  const copy = resetAfterLostPasswordCopy(member)
  return { ...copy, consequences: [...copy.consequences, RECORDED], tone: 'danger' }
}

/**
 * A create that did not answer "created", for a person who is in the list (J7-F7). Two kinds, and
 * only one offers a way on: a create this page stopped waiting for that has since landed gets
 * Reset password — the way to the one-time password the page never received, and still a
 * confirmed action, because it replaces a password. Someone who was already a member gets their
 * name and join date and nothing that would replace a password they are using. Laid out as the
 * one-time-password panel is, because it is that panel's missing half.
 *
 * Always mounted, visually hidden while there is nothing to say, so the sentence is announced when
 * it appears (LiveStatus); the buttons sit outside the live region.
 */
export function MemberCreateNotice({ outcome, onReset, onDismiss }: {
  outcome: Exclude<MemberCreateOutcome, { kind: 'failed' }> | null
  onReset: (member: TenantMember) => void
  onDismiss: () => void
}) {
  return (
    <div
      className={outcome ? 'admin-secret' : 'sr-only'}
      data-testid={outcome ? 'users-member-now' : undefined}
      data-kind={outcome?.kind}
    >
      <LiveStatus testId="users-member-status" className="admin-secret-note">{outcome?.message ?? null}</LiveStatus>
      {outcome && (
        <div className="admin-secret-actions">
          {outcome.kind === 'landed-late' && (
            <button type="button" onClick={() => onReset(outcome.member)}>
              <KeyRound className="w-3.5 h-3.5" />
              <span>Reset password for {outcome.member.displayName}…</span>
            </button>
          )}
          <button type="button" className="is-quiet" onClick={onDismiss}>Dismiss</button>
        </div>
      )}
    </div>
  )
}
