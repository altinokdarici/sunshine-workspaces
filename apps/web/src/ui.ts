import type { WorkspaceState } from "@workspaces/contract";
import { stateTone } from "./format.js";
import { type Child, h, icons, svgIcon } from "./h.js";

export const badge = (state: WorkspaceState) =>
  h(
    "span",
    {
      class: `badge tone-${stateTone(state)}`,
    },
    h("span", {
      class: "dot",
    }),
    state,
  );

export const statusDot = (state: WorkspaceState) =>
  h("span", {
    class: `dot tone-${stateTone(state)}`,
    title: state,
    role: "img",
    "aria-label": state,
  });

export const chip = (text: string, mono = false) =>
  h(
    "span",
    {
      class: mono ? "chip mono" : "chip",
    },
    text,
  );

export const emptyState = (icon: keyof typeof icons, heading: string, hint: Child) =>
  h(
    "div",
    {
      class: "card empty",
    },
    h(
      "div",
      {
        class: "empty-icon",
      },
      svgIcon(icons[icon], 22),
    ),
    h("h2", null, heading),
    h(
      "p",
      {
        class: "muted",
      },
      hint,
    ),
  );

export const banner = (text: string) =>
  h(
    "div",
    {
      class: "banner",
      role: "alert",
    },
    svgIcon(icons.alert, 14),
    text,
  );

export const skeletonRows = (n: number) =>
  h(
    "div",
    {
      class: "card rows",
      "aria-busy": "true",
      "aria-label": "Loading",
    },
    Array.from(
      {
        length: n,
      },
      () =>
        h(
          "div",
          {
            class: "row skeleton",
          },
          h("span", {
            class: "shimmer w40",
          }),
          h("span", {
            class: "shimmer w20",
          }),
        ),
    ),
  );

export const button = (label: Child, onclick: (e: Event) => void, cls = "btn") =>
  h(
    "button",
    {
      type: "button",
      class: cls,
      onclick,
    },
    label,
  );
