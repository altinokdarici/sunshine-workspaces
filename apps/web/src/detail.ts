import type { Workspace } from "@workspaces/contract";
import { api, errorText, isApiError } from "./api.js";
import { formatLabels, parseLabels, relativeTime } from "./format.js";
import { type Child, h, icons, svgIcon } from "./h.js";
import type { View } from "./list.js";
import { href, link, navigate } from "./router.js";
import { badge, banner, button, chip, emptyState, skeletonRows } from "./ui.js";

const time = (iso: string) =>
  h(
    "span",
    {
      title: iso,
    },
    relativeTime(iso),
    h(
      "span",
      {
        class: "muted",
      },
      ` · ${new Date(iso).toLocaleString()}`,
    ),
  );

const fieldRow = (label: string, value: Child) =>
  h(
    "div",
    {
      class: "kv",
    },
    h("dt", null, label),
    h("dd", null, value),
  );

export const detailView = (ns: string, key: string): View => {
  let disposed = false;
  const el = h("main", {
    class: "page",
  });
  const back = link(href("/", ns), svgIcon(icons.back, 14), "Workspaces");
  back.className = "back";

  const editForm = (w: Workspace, onDone: (w?: Workspace) => void) => {
    const ttl = h("input", {
      name: "ttl",
      value: w.ttl,
    });
    const labels = h("input", {
      name: "labels",
      value: formatLabels(w.labels),
    });
    const error = h("div", {
      class: "form-error",
      role: "alert",
    });
    return h(
      "form",
      {
        class: "card form",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const parsed = parseLabels(labels.value);
          if (typeof parsed === "string") {
            error.textContent = parsed;
            return;
          }
          try {
            onDone(
              await api.updateWorkspace(ns, key, {
                ttl: ttl.value.trim(),
                labels: parsed,
              }),
            );
          } catch (err) {
            error.textContent = errorText(err);
          }
        },
      },
      h(
        "div",
        {
          class: "form-grid",
        },
        h(
          "label",
          {
            class: "field",
          },
          h("span", null, "TTL"),
          ttl,
        ),
        h(
          "label",
          {
            class: "field",
          },
          h("span", null, "Labels"),
          labels,
        ),
      ),
      error,
      h(
        "div",
        {
          class: "form-actions",
        },
        button("Cancel", () => onDone(), "btn ghost"),
        h(
          "button",
          {
            type: "submit",
            class: "btn primary",
          },
          "Save",
        ),
      ),
    );
  };

  const render = (w: Workspace, notice?: string, editing = false) => {
    const onDelete = async () => {
      if (!confirm(`Delete workspace "${w.key}"? Its box is destroyed.`)) {
        return;
      }
      try {
        await api.deleteWorkspace(ns, key);
        navigate(href("/", ns));
      } catch (e) {
        render(w, `Delete failed: ${errorText(e)}`);
      }
    };
    const fields = editing
      ? editForm(w, (updated) => render(updated ?? w))
      : h(
          "dl",
          {
            class: "card fields",
          },
          fieldRow(
            "Image",
            h(
              "span",
              {
                class: "mono",
              },
              w.image,
            ),
          ),
          fieldRow(
            "TTL",
            h(
              "span",
              {
                class: "mono",
              },
              w.ttl,
            ),
          ),
          fieldRow(
            "Labels",
            Object.keys(w.labels).length
              ? h(
                  "span",
                  {
                    class: "chips",
                  },
                  Object.entries(w.labels).map(([k, v]) => chip(`${k}=${v}`)),
                )
              : h(
                  "span",
                  {
                    class: "muted",
                  },
                  "none",
                ),
          ),
          fieldRow("Created", time(w.createdAt)),
          fieldRow("Last active", time(w.lastActiveAt)),
          fieldRow("Expires", time(w.expiresAt)),
          fieldRow("Pending messages", String(w.pendingMessages)),
        );
    el.replaceChildren(
      back,
      notice ? banner(notice) : "",
      w.error ? banner(w.error.detail ? `${w.error.title}: ${w.error.detail}` : w.error.title) : "",
      h(
        "div",
        {
          class: "page-head",
        },
        h(
          "h1",
          {
            class: "mono key-title",
          },
          w.key,
        ),
        badge(w.state),
        h("div", {
          class: "spacer",
        }),
        editing ? null : button("Edit", () => render(w, undefined, true), "btn"),
        button("Delete", onDelete, "btn danger"),
      ),
      fields,
    );
  };

  el.replaceChildren(back, skeletonRows(4));
  api
    .getWorkspace(ns, key)
    .then((w) => !disposed && render(w))
    .catch((e) => {
      if (disposed) {
        return;
      }
      el.replaceChildren(
        back,
        isApiError(e) && e.status === 404
          ? emptyState("box", "Workspace not found", [
              "No workspace ",
              h("code", null, key),
              " in namespace ",
              h("code", null, ns),
              ".",
            ])
          : emptyState("alert", "Couldn't load workspace", errorText(e)),
      );
    });

  return {
    el,
    dispose: () => {
      disposed = true;
    },
  };
};
