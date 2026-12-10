/**
 * The four components the offline page and the top-bar popover report on — one definition, so
 * the two screens cannot describe the same outage differently (UI audit J1-F14).
 *
 * Each row speaks to two readers: `name`/`role` to anyone (what the component does for them),
 * `operatorDetail` to whoever runs the stack (what it is and where it listens). Ports differ per
 * stack — the dev backend is on 8081, the standalone compose publishes Aran on 8080 and keeps
 * Keycloak behind /auth — so a role-level line is the only one true for every reader, and the
 * ports go behind "Operator details" (J8-F22).
 */

import type { ProbeStatus } from './backendHealth';
import { IDENTITY_REALM, IDENTITY_URL } from '@/services/identityConfig';

/** A row's status: a probe's answer, or `unknown` before the first one. */
export type RowStatus = ProbeStatus | 'unknown';

export interface SystemRow {
  key: 'api' | 'iam' | 'db' | 'gateway';
  name: string;
  role: string;
  operatorDetail: string;
  status: RowStatus;
}

const DEFINITIONS: Array<Omit<SystemRow, 'status'>> = [
  {
    key: 'api',
    name: 'Aran server',
    role: 'Answers every request this page makes.',
    operatorDetail: 'aran-application, probed at /api/health — port 8081 in a development stack, 8080 in the standalone compose.',
  },
  {
    key: 'iam',
    name: 'Sign-in service',
    role: 'Checks who you are when you sign in.',
    operatorDetail: `Keycloak (realm ${IDENTITY_REALM}), probed at the address this page signs in through.`,
  },
  {
    key: 'db',
    name: 'Metadata database',
    role: 'Stores projects, datasets and schema versions.',
    operatorDetail: 'PostgreSQL, as reported by the Aran server’s own health check.',
  },
  {
    key: 'gateway',
    name: 'Web gateway',
    role: 'Serves this page and forwards its requests.',
    operatorDetail: 'The reverse proxy or dev server in front of the app. Not probed directly: it is up when the server answers through it, or the sign-in service does when the sign-in service is served from the same address as this page.',
  },
];

export const INITIAL_SYSTEMS: SystemRow[] = DEFINITIONS.map((d) => ({ ...d, status: 'unknown' }));

/**
 * Whether the sign-in probe travels through the gateway: only when the sign-in service sits under
 * this page's own address (the standalone image's /auth). A development or test stack reaches
 * Keycloak on its own port, and its answer would show the gateway up while nothing that passes
 * through it answered.
 */
function identityThroughGateway(): boolean {
  return typeof window !== 'undefined' && IDENTITY_URL.startsWith(`${window.location.origin}/`);
}

/** Rows from the three real probes. The gateway is derived from the probes that travel through it. */
export function systemsFromProbes(
  probes: { api: ProbeStatus; iam: ProbeStatus; db: ProbeStatus },
  options: { identityThroughGateway?: boolean } = {},
): SystemRow[] {
  const iamCounts = options.identityThroughGateway ?? identityThroughGateway();
  const gateway: ProbeStatus =
    probes.api === 'operational' || (iamCounts && probes.iam === 'operational') ? 'operational' : 'outage';
  const status: Record<SystemRow['key'], RowStatus> = { ...probes, gateway };
  return DEFINITIONS.map((d) => ({ ...d, status: status[d.key] }));
}

export function outageCount(rows: SystemRow[]): number {
  return rows.filter((r) => r.status === 'outage').length;
}

/** The status word shown beside a row. */
export function statusLabel(status: RowStatus): string {
  return status === 'unknown' ? 'checking' : status;
}

/** What the components that do not answer are called in a sentence: "sign-in service". */
function failingNames(rows: SystemRow[]): string[] {
  // The gateway is derived from the other probes, so it never names a cause of its own.
  return rows.filter((r) => r.status === 'outage' && r.key !== 'gateway').map((r) => r.name.toLowerCase());
}

export interface OverallHealth {
  state: 'checking' | 'offline' | 'degraded' | 'online';
  label: string;
}

/**
 * The top bar's one word. "Offline" only when the Aran server does not answer: a component down
 * behind a server that answers is named instead, because a person signed in keeps working, and an
 * OFFLINE they can see is wrong teaches them to ignore the one that is right.
 */
export function overallHealth(rows: SystemRow[]): OverallHealth {
  if (rows.every((r) => r.status === 'unknown')) return { state: 'checking', label: 'checking…' };
  if (rows.some((r) => r.key === 'api' && r.status === 'outage')) return { state: 'offline', label: 'offline' };
  const failing = failingNames(rows);
  if (failing.length > 0) return { state: 'degraded', label: `degraded: ${failing.join(', ')}` };
  return { state: 'online', label: 'online' };
}

