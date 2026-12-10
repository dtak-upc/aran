---
title: 'Licence configuration'
sidebar_label: 'Licence configuration'
description: 'Configure the database, signed-token, or unlimited licence provider for a deployment.'
# Diátaxis mode: how-to
---

Use this page to choose how a deployment gets its limits on users, projects,
storage and egress. One property, `ARAN_LICENSING_MODE`, selects which of three
providers is active:

| Mode | Where limits come from | Typical deployment |
| --- | --- | --- |
| `database` (default) | The platform's own `license` table, with defaults per plan | Hosted, multi-tenant |
| `signed-token` | A vendor-signed JWS verified against a local public key | Self-hosted commercial, air-gapped possible |
| `unlimited` | Nowhere: every tenant is uncapped | Single-node OSS install, `compose.standalone.yml` |

Everything
downstream reads the same entitlements record in every mode. See
[Licensing modes](../how-it-works/licensing-modes.md) for why the seam is
shaped that way.

## Database mode

The code's default when `ARAN_LICENSING_MODE` is not set. Limits live in the platform's own
`license` table. Both documented ways of running Aran, the standalone install and
`make all`, set `unlimited` instead.

```yaml
aran:
  licensing:
    mode: database
```

or `ARAN_LICENSING_MODE=database`.

Provisioning an organisation inserts its licence row in the same transaction. There
is no separate step. Configure what each plan grants:

```yaml
aran:
  licensing:
    plans:
      free:
        max-users: 5
        max-projects: 3
        features: []
      pro:
        max-users: 50
        max-projects: 100
        features: [AUDIT_LOG_EXPORT]
      enterprise:
        max-users: 10000
        max-projects: 10000
        features: [AUDIT_LOG_EXPORT]
```

Every plan in the `LicensePlan` enum (`free`, `pro`, `enterprise`) needs an
entry. A missing one is not caught at startup: it fails the first time Aran
resolves an organisation on that plan, with a message naming the key to add. Per-organisation overrides on the
`license` row take precedence over these defaults. This is how `ENTERPRISE`
gets negotiated limits without inventing a plan.

`features` accepts only names from the `LicenseFeature` enum. Aran rejects a
misspelling instead of silently granting nothing.

### Byte ceilings

Two per-plan limits are deliberately absent from every default plan:
`max-storage-bytes` and `max-monthly-egress-bytes`. Absent means no ceiling.
Set one to cap an organisation, which stops a runaway materialisation from
filling the volume:

```yaml
aran:
  licensing:
    plans:
      pro:
        max-storage-bytes: 107374182400        # 100 GiB
        max-monthly-egress-bytes: 53687091200  # 50 GiB
```

## Signed-token mode

Limits come from a vendor-signed JWS, verified locally against a public key.
Aran does not trust the deployment's own database for entitlement values.

```yaml
aran:
  licensing:
    mode: signed-token
    token:
      public-key-path: /etc/aran/license-public.pem
      value: <the token>
```

or:

```bash
ARAN_LICENSING_MODE=signed-token
ARAN_LICENSE_PUBLIC_KEY_PATH=/etc/aran/license-public.pem
ARAN_LICENSE_TOKEN=eyJhbGciOi…
```

Requirements:

- The public key is a standard PEM file, readable by the application's user.
  The container image declares a `VOLUME /etc/aran` for this purpose. Mount
  the PEM there.
- The `aran-adapter-license-token` JAR must be on the classpath. It is in the
  default build, and inert in `database` mode.
- You need no outbound network access. Verification is local, so this works
  air-gapped.

The plan block is unused in this mode. Limits come from the token instead.

## Unlimited mode

The OSS single-node mode. It is what `compose.standalone.yml` and the from-source
stack (`make all`) run:

```bash
ARAN_LICENSING_MODE=unlimited
```

Every organisation gets uncapped entitlements: no cap on users, projects, storage
or egress, every feature on, nothing to expire. No `license` row is
consulted, and the plan block is ignored.

This mode exists because `database` mode denies an organisation with no licence row
on file, and the standalone bootstrap creates its organisation without one,
because issuing licences is a cloud-only concern. A standalone install in `database`
mode would fail on its first project.

## What is enforced, and what is not

**Limits** come from the provider. **Current usage** always comes from the
application database, in every mode. The gate composes the two.

In signed-token mode, that split matters for security. Whoever runs the
deployment controls their database and could edit a limits row, but cannot
forge a signature. Their database is still the only authoritative answer to
how many memberships exist.

## Expiry

When the licence expires, the organisation enters **read-only mode**. Reads keep
working. Writes that pass the read-only gate return HTTP 402 with the title
`License expired`. Today those are creating a project, adding or removing a
project member, and adding a member to the organisation or leaving it. A suspended
licence does the same.

On the REST routes a licensing refusal is always a 402, and its `errorCode`
says which of three it is: `LICENSE_EXPIRED` (read-only, because the licence expired or is suspended),
`LICENSE_REQUIRED` (no licence on file) and `LICENSE_LIMIT_EXCEEDED` (a seat,
project, storage or egress ceiling, or a feature the plan lacks). The fields
each carries are in [Licensing modes](../how-it-works/licensing-modes.md#the-three-402s).
The same three codes arrive by other doors too: an operation answers 422 with
the code, a job that fails carries it, and a JDBC client gets SQLState `42501`
(`LICENSE_REQUIRED`, `LICENSE_EXPIRED`) or `54000` (`LICENSE_LIMIT_EXCEEDED`).
[Error codes](../reference/error-codes.md) lists where each code can arrive.

This is deliberate: a commercial dispute should not become an outage. If
these writes return 402 while reads still work, look at the licence first,
because it is not a bug.

In `database` mode, Aran also denies an organisation with **no** licence on file,
rather than treating it as unlimited. That is stricter than expiry: every
licence check answers 402 with the title `License required`, including the
storage check on uploads and the egress check on exports and JDBC reads. If
that is not what you want on a single-node install, run `unlimited` mode.

## Verify

As an owner, open **Administration › License**. It shows the resolved plan,
its status and expiry, where the limits come from (the active mode, with its
`aran.licensing.mode` value), every limit beside what is in use — storage
and the 30-day egress figure only when the licence sets a ceiling, and the
storage figure marked as an estimate — and which features the licence
includes. Any member sees the plan, the seat and project limits with their
counts, the features and the expiry under **Organization** in the user menu
(your avatar, bottom of the left rail).
Over HTTP, `GET /api/tenants/{tenantId}/license` returns the summary to **any
member** of the organisation: the plan, `mode`, `status`, `mutationsAllowed`,
`expiresAt`, `features`, every limit — the byte ceilings among them — and the
user and project counts. The two figures behind the byte ceilings,
`storageBytesEstimate` and `egressBytesInWindow`, are organisation-wide, so
only an owner receives them; a member's response has them null. `/api/me` does
not report any of it. **Administration › System › Deployment** shows the mode
again beside the other deployment settings.

Then confirm the mode does what you expect: in signed-token mode, editing a
limit directly in the database must have no effect.

When a licence is suspended or its expiry has passed, every page of the web
app shows a banner saying the organisation is read-only and why — suspended, or
the date it expired. The banner comes from that summary's own `status`,
`mutationsAllowed` and `expiresAt`, so it appears before anyone tries a write.
Every member sees it; owners also see a warning two weeks before an expiry.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| An error names `aran.licensing.plans.<x>` | A plan in the enum has no configured limits. Add the block. |
| Creating a project or changing members returns 402 `License expired`, reads work | Expired or suspended licence (`errorCode` `LICENSE_EXPIRED`). |
| Uploads, exports and project creation return 402 `License required` | No licence on file (`database` mode; `errorCode` `LICENSE_REQUIRED`). |
| Signed-token mode behaves like no licence (402 `License required`) | The token's subject (`sub`) is not this installation's organisation ID. The ID is under **Organization** in the user menu, with a Copy button, and the startup log line `self-hosted license loaded` names the organisation the token is for. Ask for a token issued to your ID. |
| The backend does not start, and the log shows an error creating `SignedTokenLicenseProvider` | The token is not signed with RS256, its signature does not match the public key (signed with another key, or altered), it is malformed, a claim it needs is missing, or a claim holds a value this version does not know (a plan, status or feature name). A token that fails here stops startup; it never reads as no licence. |
| Public key not found | Path is resolved inside the container. Mount the PEM into the image's `/etc/aran` volume. |
| A feature gate stays closed | The feature name is not in the token's or plan's `features`. |

## Related

- [Licensing modes](../how-it-works/licensing-modes.md): the design.
- [Configuration reference](../reference/configuration-reference.md)
