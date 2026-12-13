---
name: "Paradev Desktop — SeeWork"
description: "A calm, structured, RTL-first developer workspace design system for Arabic AI coding agents, live diffs, and terminal workflows."
---

## Overview

Paradev Desktop (SeeWork) is an Arabic-first desktop workspace for product engineers who collaborate with AI coding agents, inspect live file diffs, and approve tool executions. The visual language is **calm, editorial, and structured**: it replaces cramped, multi-bordered IDE chrome with clean tonal surface separation, generous reading whitespace, and progressive disclosure so code diffs, agent reasoning, and approval cards remain immediately scannable.

- **Directionality:** Native `dir="rtl"` and `lang="ar"` across all navigation, chat transcripts, and controls; `dir="ltr"` strictly isolated to code blocks, file paths, diffs, and terminal output.
- **Theme Polarity:** Dark mode (`#201e1c` warm charcoal surface, `#302b29` shell frame, `#eae8e6` foreground) is the default, matching the native Paradev Desktop window, with warm stone light-mode token support.

## Colors

The palette uses the original Paradev Desktop warm charcoal and stone neutral hierarchy (`#201e1c` → `#272422` → `#302b29`) with crisp `#eae8e6` primary controls, reserving muted green and amber strictly for diff and approval states.

```yaml
colors:
  success: "#22C55E"
  on-success: "#052E16"
  success-container: "#142E1F"
  on-success-container: "#86EFAC"
  warning: "#F59E0B"
  on-warning: "#451A03"
  warning-container: "#332512"
  on-warning-container: "#FCD34D"
  light:
    primary: "#2C2A28"
    on-primary: "#F5F4F3"
    primary-container: "#DAD8D6"
    on-primary-container: "#2C2A28"
    secondary: "#57534E"
    on-secondary: "#FFFFFF"
    secondary-container: "#E7E5E4"
    on-secondary-container: "#2C2A28"
    tertiary: "#78716C"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#F5F5F4"
    on-tertiary-container: "#2C2A28"
    error: "#DC2626"
    on-error: "#FFFFFF"
    error-container: "#FEE2E2"
    on-error-container: "#991B1B"
    background: "#F5F4F3"
    on-background: "#2C2A28"
    surface: "#F5F4F3"
    surface-dim: "#DAD8D6"
    surface-bright: "#FFFFFF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#ECEAE8"
    surface-container: "#DAD8D6"
    surface-container-high: "#CECBC8"
    surface-container-highest: "#C2BFBC"
    on-surface: "#2C2A28"
    surface-variant: "#E7E5E4"
    on-surface-variant: "#57534E"
    outline: "#78716C"
    outline-variant: "#D6D3D1"
    inverse-surface: "#201E1C"
    inverse-on-surface: "#EAE8E6"
    inverse-primary: "#EAE8E6"
    shadow: "#000000"
    scrim: "#000000"
  dark:
    primary: "#EAE8E6"
    on-primary: "#201E1C"
    primary-container: "#3A3431"
    on-primary-container: "#EAE8E6"
    secondary: "#A8A29E"
    on-secondary: "#201E1C"
    secondary-container: "#302B29"
    on-secondary-container: "#EAE8E6"
    tertiary: "#D6D3D1"
    on-tertiary: "#201E1C"
    tertiary-container: "#3A3431"
    on-tertiary-container: "#EAE8E6"
    error: "#F87171"
    on-error: "#450A0A"
    error-container: "#3B1818"
    on-error-container: "#FCA5A5"
    background: "#201E1C"
    on-background: "#EAE8E6"
    surface: "#201E1C"
    surface-dim: "#191716"
    surface-bright: "#3A3431"
    surface-container-lowest: "#191716"
    surface-container-low: "#272422"
    surface-container: "#302B29"
    surface-container-high: "#3A3431"
    surface-container-highest: "#453E3B"
    on-surface: "#EAE8E6"
    surface-variant: "#302B29"
    on-surface-variant: "#A8A29E"
    outline: "#78716C"
    outline-variant: "#3A3431"
    inverse-surface: "#EAE8E6"
    inverse-on-surface: "#201E1C"
    inverse-primary: "#2C2A28"
    shadow: "#000000"
    scrim: "#000000"
```

## Typography

**IBM Plex Sans Arabic** handles all Arabic and bilingual UI copy, headlines, and labels with clean geometric proportions and high legibility at small sizes. **Red Hat Mono** handles code snippets, terminal commands, file paths, and diff line counts (`tabular-nums`).

```yaml
typography:
  display-lg:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 44px
    letterSpacing: 0px
  display-lg-mobile:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: 0px
  headline-lg:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: 0px
  headline-md:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: 0px
  title-md:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-sm:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  label-lg:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  label-sm:
    fontFamily: "IBM Plex Sans Arabic"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Red Hat Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
```

## Layout & Spacing

Desktop layouts use a structured multi-pane workspace grid with a slim `52px` right icon rail, a `260px` collapsible project/chat tree, a fluid central reading column (`max-w-[760px]` for messages and composer), and a `280px` collapsible left inspector for live agent file changes. A `4px` base step governs all internal padding and pane gaps.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 20px
```

## Elevation & Depth

Hierarchy relies on **tonal surface layering** (`surface` → `surface-container-low` → `surface-container-lowest`) and `1px` `outline-variant` hairlines rather than heavy drop shadows. Only floating command palettes and composer cards use subtle ambient elevation.

## Shapes

Crisp, tight corner radii keep dense developer controls sharp and compact, matching the original desktop shell.

```yaml
rounded:
  sm: 4px
  DEFAULT: 5px
  md: 6px
  lg: 8px
  xl: 10px
  full: 9999px
```

## Motion & Micro-interaction

Transitions are brisk and functional, honoring `prefers-reduced-motion`. Hover and selection states resolve within `100ms`, while panels and drawers decelerate smoothly.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, calm, and technical in natural Arabic (`إعادة هيكلة نظام الصلاحيات`, `موافقة مرة واحدة`, `تعديلات الوكيل`).
- **Action Labels:** Use clear verb phrases (`محادثة جديدة`, `إرسال للمراجعة`, `فتح المجلد`) and avoid vague labels.
- **Code & Technical Tokens:** Keep file paths, branch names, model names (`Claude Code`, `Codex`), and terminal commands in English `dir="ltr"` with monospace typography.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Chip** → `@components/chip.html` — `chip-action`, `chip-input`, `chip-with-icon`
- **Dropdown Menu** → `@components/dropdown-menu.html` — `dropdown-menu-standard`, `dropdown-menu-with-icon`, `dropdown-menu-with-submenu`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
