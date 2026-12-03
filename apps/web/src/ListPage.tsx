import type { WorkspaceState, WorkspaceSummary } from "@workspaces/contract";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, errorText, isApiError } from "./api.js";
import { parseLabels, pollDelay, relativeTime } from "./format.js";
import { href, navigate, setParams } from "./router.js";
import {
  Banner,
  EmptyState,
  Field,
  Icon,
  LabelChips,
  Link,
  SkeletonRows,
  StatusDot,
} from "./ui.js";

const states: WorkspaceState[] = [
  "creating",
  "ready",
  "running",
  "hibernated",
  "deleting",
  "failed",
];

type ListState = {
  items: WorkspaceSummary[];
  nextCursor?: string | undefined;
  loaded: boolean;
  error?:
    | {
        status: number;
        text: string;
      }
    | undefined;
  refreshError?: string | undefined;
};

const Row = ({ ns, w }: { ns: string; w: WorkspaceSummary }) => (
  <Link to={href(`/w/${encodeURIComponent(w.key)}`, ns)}>
    <span className="row">
      <StatusDot state={w.state} />
      <span className="row-main">
        <span className="mono key">{w.key}</span>
        <LabelChips labels={w.labels} />
      </span>
      <span className="row-meta muted">
        <span title={w.lastActiveAt}>active {relativeTime(w.lastActiveAt)}</span>
        <span title={w.expiresAt}>expires {relativeTime(w.expiresAt)}</span>
      </span>
    </span>
  </Link>
);

const CreateForm = ({ ns, onClose }: { ns: string; onClose: () => void }) => {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (name: string) => String(data.get(name) ?? "").trim();
    const labels = parseLabels(get("labels"));
    if (typeof labels === "string") {
      setError(labels);
      return;
    }
    setError("");
    setBusy(true);
    try {
      const created = await api.createWorkspace(ns, get("key"), {
        ...(get("image")
          ? {
              image: get("image"),
            }
          : {}),
        ...(get("ttl")
          ? {
              ttl: get("ttl"),
            }
          : {}),
        ...(Object.keys(labels).length
          ? {
              labels,
            }
          : {}),
      });
      navigate(href(`/w/${encodeURIComponent(created.key)}`, ns));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <form className="card form" onSubmit={onSubmit}>
      <div className="form-grid">
        <Field label="Key">
          <input
            name="key"
            required
            placeholder="pr-123"
            autoComplete="off"
            pattern="[A-Za-z0-9._:\-]{1,256}"
            // biome-ignore lint/a11y/noAutofocus: form opens on explicit user action
            autoFocus
          />
        </Field>
        <Field label="Image" hint="Blank uses the server default">
          <input name="image" placeholder="default" />
        </Field>
        <Field label="TTL" hint="ISO 8601, e.g. P14D or PT12H">
          <input name="ttl" placeholder="P14D" />
        </Field>
        <Field label="Labels" hint="name=value, comma separated">
          <input name="labels" placeholder="repo=web, pr=123" />
        </Field>
      </div>
      {error ? (
        <div className="form-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          Create
        </button>
      </div>
    </form>
  );
};

export const ListPage = ({ ns, url }: { ns: string; url: URL }) => {
  const q = url.searchParams.get("q") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const [search, setSearch] = useState(q);
  const [creating, setCreating] = useState(false);
  const [list, setList] = useState<ListState>({
    items: [],
    loaded: false,
  });
  const seq = useRef(0);

  const load = useCallback(
    async (background: boolean) => {
      const mine = ++seq.current;
      if (!background) {
        setList({
          items: [],
          loaded: false,
        });
      }
      try {
        const res = await api.listWorkspaces(ns, {
          q,
          state,
        });
        if (mine === seq.current) {
          setList({
            items: res.items,
            nextCursor: res.nextCursor,
            loaded: true,
          });
        }
      } catch (e) {
        if (mine === seq.current) {
          setList((prev) =>
            prev.loaded
              ? {
                  ...prev,
                  refreshError: errorText(e),
                }
              : {
                  ...prev,
                  error: {
                    status: isApiError(e) ? e.status : 0,
                    text: errorText(e),
                  },
                },
          );
        }
      }
    },
    [
      ns,
      q,
      state,
    ],
  );

  useEffect(() => {
    void load(false);
    return () => {
      seq.current++;
    };
  }, [
    load,
  ]);

  // Poll: fast while anything is in flight, paused while the tab is hidden.
  useEffect(() => {
    if (!list.loaded) {
      return;
    }
    const timer = setTimeout(
      () => {
        if (!document.hidden) {
          void load(true);
        }
      },
      pollDelay(list.items.map((w) => w.state)),
    );
    const onVisible = () => {
      if (!document.hidden) {
        void load(true);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    list,
    load,
  ]);

  useEffect(() => {
    if (search === q) {
      return;
    }
    const t = setTimeout(
      () =>
        setParams({
          q: search.trim() || undefined,
        }),
      250,
    );
    return () => clearTimeout(t);
  }, [
    search,
    q,
  ]);

  const loadMore = async () => {
    if (!list.nextCursor) {
      return;
    }
    try {
      const res = await api.listWorkspaces(ns, {
        q,
        state,
        cursor: list.nextCursor,
      });
      setList((prev) => ({
        ...prev,
        items: [
          ...prev.items,
          ...res.items,
        ],
        nextCursor: res.nextCursor,
        refreshError: undefined,
      }));
    } catch (e) {
      setList((prev) => ({
        ...prev,
        refreshError: errorText(e),
      }));
    }
  };

  const filtered = Boolean(q || state);
  const body = list.error ? (
    list.error.status === 404 ? (
      <EmptyState icon="box" heading={`Namespace "${ns}" not found`}>
        Pick another namespace from the top bar.
      </EmptyState>
    ) : (
      <EmptyState icon="alert" heading="Couldn't load workspaces">
        {list.error.text}
      </EmptyState>
    )
  ) : !list.loaded ? (
    <SkeletonRows count={6} />
  ) : (
    <>
      {list.refreshError ? <Banner>Refresh failed: {list.refreshError}</Banner> : null}
      {list.items.length === 0 ? (
        <EmptyState icon="box" heading={filtered ? "No matching workspaces" : "No workspaces yet"}>
          {filtered ? "Try a different filter." : "Create one with “New workspace”."}
        </EmptyState>
      ) : (
        <div className="card rows">
          {list.items.map((w) => (
            <Row key={w.key} ns={ns} w={w} />
          ))}
        </div>
      )}
      {list.nextCursor ? (
        <div className="more">
          <button type="button" className="btn" onClick={loadMore}>
            Load more
          </button>
        </div>
      ) : null}
    </>
  );

  return (
    <>
      <div className="page-head">
        <h1>
          Workspaces{" "}
          <span className="count">
            {list.loaded ? `${list.items.length}${list.nextCursor ? "+" : ""}` : ""}
          </span>
        </h1>
        <div className="spacer" />
        <button type="button" className="btn primary" onClick={() => setCreating(true)}>
          <Icon name="plus" size={14} />
          New workspace
        </button>
      </div>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={14} />
          <input
            type="search"
            placeholder="Filter by key prefix"
            aria-label="Search workspaces"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          aria-label="State"
          value={state}
          onChange={(e) =>
            setParams({
              state: e.target.value || undefined,
            })
          }
        >
          <option value="">All states</option>
          {states.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn icon"
          aria-label="Refresh"
          onClick={() => void load(true)}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>
      {creating ? <CreateForm ns={ns} onClose={() => setCreating(false)} /> : null}
      {body}
    </>
  );
};
