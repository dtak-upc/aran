---
title: 'The web app: screen sizes, colour, times and copying'
sidebar_label: 'The web interface'
description: 'How the web app fits your window, which widths it supports, how it states times and numbers, and what it promises about colour contrast and copying.'
# Diátaxis mode: reference
---

This page lists what the web app promises about how it looks and reads. It
does not teach a task. An automated check stands behind each promise, so a
later change cannot quietly break it.

## Screen sizes

The app fits the window. The navigation changes shape at two widths:

| Window width | Navigation | What changes |
| --- | --- | --- |
| 1280 px and wider | A labelled rail, 224 px wide | The layout every screen was designed at |
| 768 – 1279 px | An icon rail, 56 px wide | Every link keeps its name: a label appears beside it when the pointer rests on it or it has keyboard focus (Escape dismisses it), and screen readers read the name. The page gets the width back |
| Below 768 px | No rail. A menu button in the top bar, **Open navigation**, opens the navigation as a sheet | The sheet closes with its own **Close navigation** button, on Escape, when you follow a link, and when the page changes any other way, such as the browser's Back button |

**The minimum supported width is 320 px.** Down to it, no page scrolls
sideways as a whole. A wide table scrolls inside its own box, and a pinned
column has to leave the rest of the row room to scroll in, so the datasets
list pins its columns only where the box can hold them:

| Window width | Datasets list |
| --- | --- |
| Below 768 px | Nothing is pinned. A dataset's status, the reason it failed and its retry button (such as **Retry bootstrap**) or **Review changes** button sit on a line under its name, and the row actions are at the right end of the row |
| 768 – 1023 px | The row actions stay at the right edge while the table scrolls. The name scrolls with the row |
| 1024 px and wider | The row actions stay at the right edge and the dataset's name at the left edge. The name's cell is at most 22 rem wide: a longer name is cut (the whole name shows on hover and on the dataset's page) and the status goes on a line under it |

The data products list pins the same way: its row actions from 768 px, its
product's name from 1024 px, and below 768 px nothing, with the age of the
product's data on a line under its name.
Tables that have only row actions, such as the repositories list, keep them at
the right edge at every width.
Below 320 px the page scrolls sideways instead of squeezing its content.

**Administration**, which an owner may need from a phone, turns its sidebar into a
row of tabs below 768 px.

Two screens are built for a pointer and a wide window: the schema graph on
**Alignments** and the **Query workbench**. Below 768 px you can read them and run a
query; authoring an alignment on a phone is not supported.

## Colour

The app follows your operating system's light or dark setting until you choose
one in the account menu (**Light**, **Dark** or **System**).

The page's text and its chips reach the WCAG 2.2 AA contrast ratio, 4.5:1, in
both skins, and a status is never carried by colour alone: **Ready**,
**Failed** and **Schema drift** are words in a chip. Both skins' colour tokens
are checked against these ratios on every build, and a browser check runs an
accessibility scan over the main pages in both skins. That scan reads the
page's text. It does not read text drawn inside the schema graphs, the
Alignments canvas and the result charts, which use their own colours; the
schema map in the workbench has been moved onto the tokens, the others have not.
Several hundred small labels are also still set at 10 px or less; the
contrast promise covers their colour, not their size.

## Times and numbers

Every time says its zone, and its day:

- An **instant**, such as when a version was promoted or a dataset last
  refreshed, reads `30 Sep 2026, 16:02 UTC+2` in your own zone, so the UTC time
  can always be worked out from the text. With a pointer, hovering it shows the
  same instant in UTC, `2026-09-30 14:02:11 UTC`, which is what an API
  response, a JDBC column or an audit export shows. That form is a hover
  detail: a keyboard or a touch screen does not show it.
- A column of days, such as when a project was created, shows the day alone;
  hover it for the instant.
- A line that says when what you are looking at was **read**, such as
  `Showing what was read at 14:02 UTC`, is always in UTC. It leaves the day
  out when the read was today.
- An **age** reads `5 min ago`, `3 h ago` or `2 d ago`. After a month it
  becomes a date. `never` means the thing has not happened. If your computer's
  clock is behind the server's, something that has just happened reads
  `just now` rather than a time in the future. Hovering an age shows the
  instant it stands for, in your zone and in UTC; as with an instant, a keyboard
  or a touch screen does not show it.

Numbers use commas to group thousands whatever your system language is
(`2,100,000`). A count that is an estimate starts with a tilde (`~1,200`) and
says where it comes from. A figure that is missing is a dash, never `0`.

## Copying

Names, identifiers and IRIs on the screen are selectable. Where you are likely
to paste one into a query, a **Copy** button sits beside it. The button says
**Copied** only when your browser's clipboard accepted the text. On a page
served over plain `http://` the browser does not offer a clipboard, so the
button says it could not copy and the text stays selectable.
