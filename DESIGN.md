# Design System: Apple Editorial

Locked by Abdul Basit on 18 December 2026.

## Direction

Apple Editorial White is the locked light design. Apple Editorial Black is the matching dark theme. The product should feel like a calm editorial system for revenue recovery: white or true black background, black or white typography, one blue accent, hairline dividers, generous whitespace and precise alignment.

Reference image: `docs/design/apple-editorial-white.webp`.

## Principles

- One job per screen: who owns this lead, how much time is left, what happens next.
- Giant editorial headline, restrained supporting copy.
- Queue and inspector are the working surface. Decoration never competes with urgency.
- Demo data is always labelled. No invented testimonials, revenue or percentage claims.
- Human approval is visible before any recovery message sends.
- Mobile is a designed layout, not a shrunken desktop screen.

## Light tokens: Apple Editorial White

| Token | Value | Use |
| --- | --- | --- |
| Background | `#ffffff` | Page background |
| Surface | `#ffffff` | Cards and queue |
| Soft surface | `#f5f5f7` | Summary and draft panels |
| Selected surface | `#f0f6ff` | Selected queue row |
| Text | `#1d1d1f` | Primary typography |
| Muted text | `#6e6e73` | Secondary typography |
| Hairline | `#d2d2d7` | Borders |
| Soft hairline | `#e8e8ed` | Internal dividers |
| Blue accent | `#0066cc` | Links and focus |
| Green | `#248a3d` | Replied and booked |
| Red | `#d70015` | Breached |
| Amber | `#b25000` | At risk |
| Inverse background | `#1d1d1f` | Primary button |
| Inverse text | `#ffffff` | Primary button text |

## Dark tokens: Apple Editorial Black

| Token | Value | Use |
| --- | --- | --- |
| Background | `#000000` | Page background |
| Surface | `#0a0a0c` | Cards and queue |
| Soft surface | `#161617` | Summary and draft panels |
| Selected surface | `#0a1f3d` | Selected queue row |
| Text | `#f5f5f7` | Primary typography |
| Muted text | `#a1a1a6` | Secondary typography |
| Hairline | `#424245` | Borders |
| Soft hairline | `#2c2c2e` | Internal dividers |
| Blue accent | `#2997ff` | Links and focus |
| Green | `#30d158` | Replied and booked |
| Red | `#ff453a` | Breached |
| Amber | `#ff9f0a` | At risk |
| Inverse background | `#f5f5f7` | Primary button |
| Inverse text | `#000000` | Primary button text |

## Typography

- System sans stack starting with SF Pro on Apple devices.
- Hero headline uses tight tracking and a 0.96 line height.
- Section kickers are uppercase, small and letter spaced.
- Body copy stays short, plain and operational.

## Layout

- Desktop: hero, recovery timeline and queue in three columns.
- Bottom: proof metrics left, inspector right.
- Phone: single column, hero first, timeline second, queue third, inspector last.
- Cards use 18px radius and hairline borders. Shadows stay subtle in light mode and off in dark mode.

## Theme behaviour

- First visit follows `prefers-color-scheme`.
- Toggle choice persists in localStorage under `lead-recovery-theme`.
- Inline theme script sets the theme before paint to avoid a flash of the wrong theme.
- Every component uses semantic CSS variables. No component hardcodes a light only colour.

## Accessibility

- Semantic landmarks and headings.
- Keyboard usable buttons, filters, search and message editing.
- Visible focus outline in the blue accent.
- Status is communicated with text, not colour alone.
- Contrast targets WCAG AA for text and controls.
- Reduced motion preference disables smooth scrolling and progress transitions.

## Do not add

- Purple gradients, glass soup, glow cards or generic SaaS decoration.
- Fake customer logos, testimonials, revenue claims or percentage claims.
- Em dashes in product copy, docs or marketing text.
