---
title: 'Install'
sidebar_label: 'Install'
description: 'Start Aran with one Docker Compose command, find the first-run password, sign in as the owner, and stop it again.'
# Diátaxis mode: tutorial
---

This page starts Aran on your machine from one Compose file, the standalone
stack, and signs you in as its first owner. Start here if you want to use Aran.
If you want to change Aran's code, use the [Quickstart](./quickstart.md)
instead: it runs the developer stack from source.

## Before you start

| You need | Why |
| --- | --- |
| Docker 24 or later, with Compose v2 | Every part of the stack runs as a container |
| Git | To get the Compose file and the sources the images are built from |
| Port 8080 free on your machine | Aran's only published port, bound to loopback. If it is taken, [pick another port](../run/standalone.md#what-is-running) before the first start |

## Step 1: Start the stack

```bash
git clone https://github.com/dtak-upc/aran
cd aran
docker compose -f compose.standalone.yml up --build
```

`--build` builds Aran's own images from your checkout. The first start also
downloads the images for PostgreSQL, Keycloak, Fuseki and Garage, so it takes
longer than later starts. The command stays in the foreground and prints the
log of every service. Run the next commands in a second terminal.

## Step 2: Find the first-run password

The first start creates one organisation and one owner account. The owner's
username is `alice`. Unless you set `ARAN_ADMIN_PASSWORD` before the first
start, Aran generates a password and prints it once to the `aran-app` log, in a
banner headed "Aran first-run administrator" with the username beside it. This
command finds it:

```bash
docker compose -f compose.standalone.yml logs aran-app | grep -A3 -E 'first-run administrator|Bootstrapped tenant'
```

If you set `ARAN_ADMIN_PASSWORD`, that value is the password and no banner is
printed. Aran does not store the password anywhere. If you lose it, see
[Locked out: reset a password](../run/standalone.md#locked-out-reset-a-password).
[The first-run administrator password](../run/standalone.md#the-first-run-administrator-password)
has the details.

## Step 3: Sign in

1. Open `http://localhost:8080`. Aran shows its sign-in page. Until the
   first member signs in, the page also shows a card headed **First time on
   this server?** with the same log command.
2. Click **continue with single sign-on**.
3. Enter the username `alice` and the password from the log.
4. Choose a new password when asked. The first-run password is temporary.

The dashboard opens on an empty workspace. Your account owns the organisation,
so you can create projects, register repositories and add colleagues.

Sign-in works only at `http://localhost:8080` on the machine that runs the
stack. To use a stack on a server, see
[Reaching it from another machine](../run/standalone.md#reaching-it-from-another-machine).

## Step 4: Use it

The [full walkthrough](./walkthrough.md) takes the empty workspace to three
integrated datasets and queries across them. Its sample files are in
`demo/seminar/` in the repository you cloned.

## Stop and start again

Press Ctrl+C in the terminal that runs the stack, or run:

```bash
docker compose -f compose.standalone.yml stop
```

Both stop the containers and keep them. To start them again, run this from
the `aran` directory:

```bash
docker compose -f compose.standalone.yml up
```

`docker compose -f compose.standalone.yml down` removes the containers and
keeps the data: projects, datasets, users and passwords live in named volumes,
and the next `up` finds them.

To delete the stack and everything stored in it:

```bash
docker compose -f compose.standalone.yml down -v
```

The next start creates the organisation again and prints a new first-run
password.

## Everything else

[Run Aran standalone](../run/standalone.md) covers what the stack
runs, how to verify an install, and the development defaults to override
before other people use it.
