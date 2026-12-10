---
title: 'Cutting a release'
sidebar_label: 'Releasing'
description: 'The steps that turn a commit on main into a tagged release whose image tags no longer move.'
# Diátaxis mode: how-to
---

How to cut a release of the platform: one version number in every place that
states it, a dated changelog entry, published images, and a tag.

Aran is pre-1.0, so a breaking change goes into a minor release (`0.2.0`), and
a release with fixes only is a patch (`0.1.1`).

## What carries the version

The platform (the Java modules, `aran-web`, `aran-lake`) has one version.
These files state it:

| File | What to set |
|---|---|
| `build.gradle` | `version = 'X.Y.Z'`. CI tags the images with it, and the documentation footer shows it. |
| `compose.standalone.yml` | The three default image tags, `${ARAN_VERSION:-X.Y.Z}`. A test, `PublishedImagesTest`, fails when they differ from `build.gradle`. |
| `aran-web/package.json` | `"version"` |
| `aran-lake/pyproject.toml` | `version` |
| `CITATION.cff` | `version` and `date-released` |

`aran-client` and `aran-mcp` have their own version numbers
(`aran-client/pyproject.toml`, `aran-mcp/aran_mcp/_version.py`). Raise one
only when that package changed. Neither is published to PyPI, so there is
nothing to upload.

## Steps

1. **Write the release commit** on a branch. Set the version in the files
   above, without `-SNAPSHOT`. In `CHANGELOG.md`, rename `[Unreleased]` to
   `[X.Y.Z] — <date>`, start a new empty `[Unreleased]` above it, and update
   the two link references at the end of the file. If the release changes
   which versions get security fixes, update `SECURITY.md`.
2. **Pass every gate on that commit.** `./scripts/validate.sh` must end with
   `VALIDATION: ALL GREEN`. Run the browser suite (`make e2e`) and the
   standalone smoke test (`scripts/standalone-smoke.sh`) as well: neither is
   part of the default gate.
3. **Merge to `main`.** CI's image job then publishes `aran`, `aran-lake` and
   `aran-freyja` to `ghcr.io/dtak-upc` under three tags: the version,
   `latest` and `sha-<short commit>`. Wait for it, and check that the three
   images exist under the version tag.
4. **Tag the merge commit** `vX.Y.Z` and push the tag. Create the GitHub
   release from the changelog entry.
5. **Move `main` to the next version at once.** Set `build.gradle` and the
   compose defaults to the next `-SNAPSHOT` in the very next commit on `main`.
   CI publishes the version tag again on every push to `main` for as long as
   `build.gradle` declares that version, so the released images are fixed only
   from this commit on.

The documentation site is built and deployed from `main` by the docs
workflow. It has no per-release copies: the site always describes `main`, and
its footer names the version `build.gradle` declares.

## Check the release

From a clean directory, follow [Install](../start-here/install.md)
against the tag, without `--build`, so that the stack runs the published
images:

```bash
git clone --branch vX.Y.Z https://github.com/dtak-upc/aran.git
cd aran
docker compose -f compose.standalone.yml up -d
```

Sign in, and run the [walkthrough](../start-here/walkthrough.md) to its
first query.

## Related

- [Branching and the merge gate](./branching-and-merge-gate.md)
- [Published images](../run/production-build.md#published-images)
