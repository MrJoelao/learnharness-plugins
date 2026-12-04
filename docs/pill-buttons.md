# Pill buttons: optical correction

Mandatory for every fully rounded element (`border-radius` = half the height) that holds text, with or without an icon: pill buttons, chips, badges, tags and the items of a pill segmented control. Circles with only an icon, dots, spinners, sliders and toggles are out of scope. This rule does not turn other controls into pills.

## Why equal padding is wrong

The round ends take away visible space, so a numerically equal padding looks tighter on the curved side, and a geometrically centred icon looks off-centre.

## The rule

| Value | Definition |
| --- | --- |
| `--pill` | Total height: 16, 20, 24, 28 or 40px |
| `--r` | `--pill / 2` |
| `--py` | `0` (the explicit height sets the vertical space; a wrapping pill uses `min-height` and a small `--py`) |
| `--px` | `--pill / 3`, the optical padding |
| `--edge` | `--pill * (1 - pi / 4) / 4`, the compensation for the curve |
| Text side | `--px + --edge` |
| Icon side | `(--pill - 1lh) / 2`, so the icon is concentric with the round end |
| Icon size | `1lh` by `1lh`, never a fixed size or `100%` |

Subtract the border width from both paddings (`--bw`), so the insets are measured from the outer edge.

`--edge` equals `r * (1 - pi / 4) * r / pill` with `r = pill / 2`. Always write the reduced form: the long one multiplies two lengths, which most CSS engines reject.

A trailing round button (a chip's remove button) is also concentric: end padding `(--pill - button size) / 2 - --bw`.

## In plugins

Use `.lh-pill` from [`shared/plugin-base.css`](../shared/plugin-base.css), inside `.lh-root`. Do not re-implement the formula in a plugin stylesheet.

## Usage

```html
<button class="lh-pill" data-icon="start">
  <svg aria-hidden="true">…</svg>
  <span>Run</span>
</button>
```

- `data-icon="start"`, `"end"` or `"both"` marks the icon sides. Omit it for text only.
- The icon is a direct `<svg>` child.
- The class sets geometry only. Add colours and the border in your own scoped class.
- Change the height with `--pill` (default 28px): `.lh-root .my-chip { --pill: 24px; }`.
- A borderless pill sets `--bw: 0px`.

## Never

- `padding: 12px 16px`, or any hand-picked equal padding, on a pill.
- `border-radius: 9999px` on a text element without the variables above.
- A manual nudge such as `+4px` instead of `--edge`.
- A fixed icon size inside a pill.
- `justify-content: center` as the fix for optical balance.

## Checklist

Check all three variants: icon at the start, icon at the end, no icon.

- [ ] The pill looks balanced to the eye, not only in numbers.
- [ ] The icon is centred on the text line and concentric with the round end.
- [ ] Removing or moving the icon keeps the pill balanced.
- [ ] `--edge` comes from the formula.
