---
name: "TestForge QA"
description: "Dark-first, high-density enterprise QA and Playwright test automation control plane designed for engineering clarity and rapid diagnostics."
---

## Overview

TestForge QA is a high-density, dark-first developer control plane built for engineering and QA teams managing and executing Playwright test suites directly from the browser. The aesthetic is **precision technical minimalism**: deep slate surfaces (`#020617` and `#0F172A`), crisp `1px` structural borders (`#1E293B`), tabular monospace telemetry, and semantic status signals in emerald, amber, and rose. Every pixel prioritizes signal over decoration—keeping test IDs, selectors, URLs, and execution logs effortlessly scannable under sustained engineering workflows.

## Colors

The palette anchors on deep slate neutrals to prevent eye fatigue and make semantic pass/fail/flaky signals pop without neon glare.

- **Primary (Emerald):** Signals active execution, passing assertions, and primary run actions (`Run Selected Suite`).
- **Secondary (Sky):** Highlights active worker nodes, network telemetry, and neutral informational states.
- **Warning (Amber):** Flags flaky tests, retry counts, and medium-severity accessibility or performance regressions.
- **Error (Rose):** Isolates deterministic failures, broken selectors, and critical WCAG violations.

```yaml
colors:
  primary: "#10B981"
  on-primary: "#022C22"
  primary-container: "#064E3B"
  on-primary-container: "#6EE7B7"
  secondary: "#38BDF8"
  on-secondary: "#082F49"
  secondary-container: "#0C4A6E"
  on-secondary-container: "#7DD3FC"
  success: "#10B981"
  on-success: "#022C22"
  success-container: "#064E3B"
  on-success-container: "#6EE7B7"
  warning: "#F59E0B"
  on-warning: "#451A03"
  warning-container: "#451A03"
  on-warning-container: "#FCD34D"
  error: "#FB7185"
  on-error: "#4C0519"
  error-container: "#4C0519"
  on-error-container: "#FDA4AF"
  background: "#020617"
  on-background: "#F8FAFC"
  surface: "#020617"
  surface-container-low: "#0B1120"
  surface-container: "#0F172A"
  surface-container-high: "#1E293B"
  surface-container-highest: "#334155"
  on-surface: "#F8FAFC"
  on-surface-variant: "#94A3B8"
  outline: "#475569"
  outline-variant: "#1E293B"
```

## Typography

A three-role technical pairing balances geometric clarity for headings, neo-grotesque legibility for dense UI controls, and crisp monospace alignment for test IDs, Playwright selectors, target URLs, and terminal logs. All numeric metrics, timestamps, and duration badges use `tabular-nums`.

```yaml
typography:
  headline-lg:
    fontFamily: "Red Hat Text"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Red Hat Text"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.15px
  headline-sm:
    fontFamily: "Red Hat Text"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  label-md:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.2px
  mono-md:
    fontFamily: "Red Hat Mono"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Red Hat Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Desktop-first control plane built around a fixed `240px` left navigation rail (`surface-container-low` with a `1px` right border in `outline-variant`) and a fluid main workspace (`surface`, max-width unrestricted for dense tables and split-pane trace inspection, padded `24px`). A strict `4px` / `8px` spacing scale keeps form controls, dense data tables, and split panes aligned.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 24px
```

## Elevation & Depth

Hierarchy relies on **low-contrast tonal layering and crisp 1px borders** rather than drop shadows. Base canvas sits at `surface` (`#020617`), cards and panels step up to `surface-container` (`#0F172A`) with a `1px` `outline-variant` (`#1E293B`) border, and interactive controls or active rows step up to `surface-container-high` (`#1E293B`). No heavy drop shadows, no backdrop blurs, and no decorative glow effects.

## Shapes

Sharp, utilitarian corner radii keep the developer workspace structured and compact: `4px` for status badges and inline code pills, `6px` (`DEFAULT`) for buttons and inputs, and `8px` (`md`) for cards, panels, and trace viewers.

```yaml
rounded:
  sm: 4px
  DEFAULT: 6px
  md: 8px
  lg: 12px
  full: 9999px
```

## Motion & Micro-interaction

Motion is immediate and mechanical. Hover, focus, and toggle transitions settle in `100ms` (`ease-out`) with zero decorative looping animations. Only live worker heartbeats or active test step spinners indicate real-time execution.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 180ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, engineering-grade, zero marketing fluff.
- **Capitalisation:** Sentence case for headings, buttons, and table headers; uppercase monospace or compact badges only for short status/severity tags (`PASS`, `FAIL`, `FLAKY`, `CRITICAL`, `SERIOUS`).
- **Action labels:** Concrete verb phrases (`Run Selected Suite`, `Inspect Trace`, `Approve Baseline`, `Rotate Secret`).
- **Data realism:** Use authentic Playwright selectors (`[data-testid="checkout-submit"]`, `getByRole('button', { name: 'Pay now' })`), real Web Vitals (`LCP 1.8s`, `CLS 0.03`, `INP 94ms`), and real WCAG 2.1 AA rules (`color-contrast`, `button-name`, `image-alt`).

## Components

Tokens are mirrored in `frontend/css/tokens.css`; every component is a class in
`frontend/css/app.css`. The living sticker sheet is the in-app route `#/styleguide`
(`frontend/js/pages/styleguide.js`): copy markup from there instead of inventing styles.

- **Badge**: `.badge` (`.pass` `.fail` `.flaky` `.running`), `.badge.numeric`, `.dot`, `.chip`
- **Button**: `.btn` (`.primary` `.secondary` `.ghost` `.danger`), `.btn.icon-only`, `.btn.sm`
- **Card**: `.card` + `.card-head` / `.card-body` / `.card-foot`, `.card.interactive`, `.kpi`
- **Input field**: `.field` + `.input` / `.select` / `.textarea`, `.input-icon`, `.switch`, `.seg`, `.choice`
- **Table**: `.table-wrap` + `table.table` (`.interactive`), sticky headers
- **Overlays**: `modal()`, `drawer()`, `menu()`, `toast()` in `frontend/js/lib.js`

### Layout rule: minimal page scroll

The shell fills the viewport (`.app`). Pages put long content into panels that scroll on their own
(`.card-body.scroll`, `.table-wrap`, `.split`) and open details in a right-hand drawer rather than a new page.
A page should fit a 1440×900 screen without scrolling the whole page.
