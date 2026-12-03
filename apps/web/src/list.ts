import type { WorkspaceState, WorkspaceSummary } from "@workspaces/contract";
import { api, errorText, isApiError } from "./api.js";
import { parseLabels, pollDelay, relativeTime } from "./format.js";
import { h, icons, svgIcon } from "./h.js";
import { href, link, navigate, setParams } from "./router.js";
import { banner, button, chip, emptyState, skeletonRows, statusDot } from "./ui.js";

const states: WorkspaceState[] = [
  "creating",
  "ready",
  "running",
  "hibernated",
  "deleting",
  "failed",
];

export type View = {
  el: HTMLElement;
  dispose: () => void;
};

const row = (ns: string, w: WorkspaceSummary) =>
  link(
    href(`/w/${encodeURIComponent(w.key)}`, ns),
    h(
      "span",
      {
        class: "row",
      },
      statusDot(w.state),
      h(
        "span",
        {
          class: "row-main",
        },
        h(
          "span",
          {
            class: "mono key",
          },
          w.key,
        ),
        h(
          "span",
          {
            class: "chips",
          },
          Object.entries(w.labels).map(([k, v]) => chip(`${k}=${v}`)),
        ),
      ),
      h(
        "span",
        {
          class: "row-meta muted",
        },
        h(
          "span",
          {
            title: w.lastActiveAt,
          },
          `active ${relativeTime(w.lastActiveAt)}`,
        ),
        h(
          "span",
          {
            title: w.expiresAt,
          },
          `expires ${relativeTime(w.expiresAt)}`,
        ),
      ),
    ),
  );

const field = (label: string, input: HTMLElement, hint?: string) =>
  h(
    "label",
    {
      class: "field",
    },
    h("span", null, label),
    input,
    hint
      ? h(
          "small",
          {
            class: "muted",
          },
          hint,
        )
      : null,
  );

const createForm = (ns: string, onDone: () => void) => {
  const key = h("input", {
    name: "key",
    required: true,
    placeholder: "pr-123",
    autocomplete: "off",
    pattern: "[A-Za-z0-9._:\\-]{1,256}",
  });
  const image = h("input", {
    name: "image",
    placeholder: "default",
  });
  const ttl = h("input", {
    name: "ttl",
    placeholder: "P14D",
  });
  const labels = h("input", {
    name: "labels",
    placeholder: "repo=web, pr=123",
  });
  const error = h("div", {
    class: "form-error",
    role: "alert",
  });
  const submit = h(
    "button",
    {
      type: "submit",
      class: "btn primary",
    },
    "Create",
  );
  const form = h(
    "form",
    {
      class: "card form",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        error.textContent = "";
        const parsed = parseLabels(labels.value);
        if (typeof parsed === "string") {
          error.textContent = parsed;
          return;
        }
        submit.disabled = true;
        try {
          const created = await api.createWorkspace(ns, key.value.trim(), {
            ...(image.value.trim()
              ? {
                  image: image.value.trim(),
                }
              : {}),
            ...(ttl.value.trim()
              ? {
                  ttl: ttl.value.trim(),
                }
              : {}),
            ...(Object.keys(parsed).length
              ? {
                  labels: parsed,
                }
              : {}),
          });
          onDone();
          navigate(href(`/w/${encodeURIComponent(created.key)}`, ns));
        } catch (err) {
          error.textContent = errorText(err);
        } finally {
          submit.disabled = false;
        }
      },
    },
    h(
      "div",
      {
        class: "form-grid",
      },
      field("Key", key),
      field("Image", image, "Blank uses the server default"),
      field("TTL", ttl, "ISO 8601, e.g. P14D or PT12H"),
      field("Labels", labels, "name=value, comma separated"),
    ),
    error,
    h(
      "div",
      {
        class: "form-actions",
      },
      button("Cancel", onDone, "btn ghost"),
      submit,
    ),
  );
  queueMicrotask(() => key.focus());
  return form;
};

export const listView = (ns: string): View => {
  const params = new URLSearchParams(location.search);
  let q = params.get("q") ?? "";
  let state = params.get("state") ?? "";
  let items: WorkspaceSummary[] = [];
  let nextCursor: string | undefined;
  let loaded = false;
  let error: string | undefined;
  let refreshError: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  let disposed = false;

  const count = h("span", {
    class: "count",
  });
  const body = h("div");
  const formSlot = h("div");
  const search = h("input", {
    type: "search",
    placeholder: "Filter by key prefix",
    "aria-label": "Search workspaces",
    value: q,
  });
  const stateSelect = h(
    "select",
    {
      "aria-label": "State",
    },
    h(
      "option",
      {
        value: "",
      },
      "All states",
    ),
    states.map((s) =>
      h(
        "option",
        {
          value: s,
          selected: s === state,
        },
        s,
      ),
    ),
  );

  const render = () => {
    count.textContent = loaded ? String(items.length) + (nextCursor ? "+" : "") : "";
    if (!loaded && !error) {
      body.replaceChildren(skeletonRows(6));
      return;
    }
    if (error) {
      body.replaceChildren(
        error.startsWith("404")
          ? emptyState(
              "box",
              `Namespace "${ns}" not found`,
              "Pick another namespace from the top bar.",
            )
          : emptyState("alert", "Couldn't load workspaces", error),
      );
      return;
    }
    if (items.length === 0) {
      body.replaceChildren(
        refreshError ? banner(refreshError) : "",
        emptyState(
          "box",
          q || state ? "No matching workspaces" : "No workspaces yet",
          q || state ? "Try a different filter." : "Create one with “New workspace”.",
        ),
      );
      return;
    }
    body.replaceChildren(
      refreshError ? banner(`Refresh failed: ${refreshError}`) : "",
      h(
        "div",
        {
          class: "card rows",
        },
        items.map((w) => row(ns, w)),
      ),
      nextCursor
        ? h(
            "div",
            {
              class: "more",
            },
            button("Load more", loadMore),
          )
        : "",
    );
  };

  const schedule = () => {
    clearTimeout(timer);
    if (disposed) {
      return;
    }
    timer = setTimeout(
      () => {
        if (document.hidden) {
          schedule();
          return;
        }
        void load(true);
      },
      pollDelay(items.map((w) => w.state as WorkspaceState)),
    );
  };

  const load = async (background = false) => {
    const mine = ++seq;
    if (!background) {
      loaded = false;
      error = undefined;
      render();
    }
    try {
      const list = await api.listWorkspaces(ns, {
        q,
        state,
      });
      if (mine !== seq || disposed) {
        return;
      }
      items = list.items;
      nextCursor = list.nextCursor;
      loaded = true;
      refreshError = undefined;
      error = undefined;
    } catch (e) {
      if (mine !== seq || disposed) {
        return;
      }
      if (loaded) {
        refreshError = errorText(e);
      } else {
        error = isApiError(e) && e.status === 404 ? `404 ${errorText(e)}` : errorText(e);
      }
    }
    render();
    schedule();
  };

  async function loadMore() {
    if (!nextCursor) {
      return;
    }
    try {
      const list = await api.listWorkspaces(ns, {
        q,
        state,
        cursor: nextCursor,
      });
      items = [
        ...items,
        ...list.items,
      ];
      nextCursor = list.nextCursor;
      refreshError = undefined;
    } catch (e) {
      refreshError = errorText(e);
    }
    render();
  }

  let debounce: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      q = search.value;
      setParams({
        q: q.trim() || undefined,
      });
      void load();
    }, 250);
  });
  stateSelect.addEventListener("change", () => {
    state = stateSelect.value;
    setParams({
      state: state || undefined,
    });
    void load();
  });
  const onVisible = () => {
    if (!document.hidden && loaded) {
      void load(true);
    }
  };
  document.addEventListener("visibilitychange", onVisible);

  const openForm = () => {
    formSlot.replaceChildren(createForm(ns, () => formSlot.replaceChildren()));
  };

  const el = h(
    "main",
    {
      class: "page",
    },
    h(
      "div",
      {
        class: "page-head",
      },
      h("h1", null, "Workspaces ", count),
      h("div", {
        class: "spacer",
      }),
      button(
        [
          svgIcon(icons.plus, 14),
          "New workspace",
        ],
        openForm,
        "btn primary",
      ),
    ),
    h(
      "div",
      {
        class: "toolbar",
      },
      h(
        "div",
        {
          class: "search",
        },
        svgIcon(icons.search, 14),
        search,
      ),
      stateSelect,
      button(svgIcon(icons.refresh, 14), () => void load(true), "btn icon"),
    ),
    formSlot,
    body,
  );
  el.querySelector(".btn.icon")?.setAttribute("aria-label", "Refresh");

  void load();
  return {
    el,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(debounce);
      document.removeEventListener("visibilitychange", onVisible);
    },
  };
};
