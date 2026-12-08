import type { MessageStatus, Workspace } from "@workspaces/contract";
import { useEffect, useState } from "react";
import { api, errorText, isApiError } from "../api-client.js";
import { Badge } from "../components/badge.js";
import { Banner } from "../components/banner.js";
import { Conversation } from "../components/conversation.js";
import { EditWorkspaceForm } from "../components/edit-workspace-form.js";
import { EmptyState } from "../components/empty-state.js";
import { InfoCell } from "../components/info-cell.js";
import { LabelChips } from "../components/label-chips.js";
import { Link } from "../components/link.js";
import { SkeletonRows } from "../components/skeleton-rows.js";
import { Stat } from "../components/stat.js";
import { isTransient, shortRelative } from "../lib/format.js";
import { href, navigate } from "../lib/router.js";

const messageTone: Record<MessageStatus, string> = {
  queued: "queued",
  running: "running",
  done: "ok",
  failed: "fail",
};

type Load =
  | {
      kind: "loading";
    }
  | {
      kind: "ok";
      w: Workspace;
    }
  | {
      kind: "error";
      status: number;
      text: string;
    };

export const WorkspacePage = ({ ns, wsKey }: { ns: string; wsKey: string }) => {
  const [load, setLoad] = useState<Load>({
    kind: "loading",
  });
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState<MessageStatus>();

  useEffect(() => {
    let live = true;
    api
      .getWorkspace(ns, wsKey)
      .then((w) => {
        if (live) {
          setLoad({
            kind: "ok",
            w,
          });
        }
      })
      .catch((e) => {
        if (live) {
          setLoad({
            kind: "error",
            status: isApiError(e) ? e.status : 0,
            text: errorText(e),
          });
        }
      });
    return () => {
      live = false;
    };
  }, [
    ns,
    wsKey,
  ]);

  const current = load.kind === "ok" ? load.w : undefined;
  // Follow lifecycle transitions (and wake-ups) while the page is open.
  useEffect(() => {
    if (!current || !(isTransient(current.state) || current.state === "hibernated")) {
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api
        .getWorkspace(ns, wsKey)
        .then((w) => {
          if (live) {
            setLoad({
              kind: "ok",
              w,
            });
          }
        })
        .catch(() => {
          if (live) {
            setLoad({
              kind: "ok",
              w: {
                ...current,
              },
            });
          }
        });
    }, 2000);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [
    current,
    ns,
    wsKey,
  ]);

  const back = (
    <Link to={href("/", ns)} className="back">
      ← Workspaces
    </Link>
  );

  if (load.kind === "loading") {
    return (
      <>
        {back}
        <SkeletonRows count={4} />
      </>
    );
  }
  if (load.kind === "error") {
    return (
      <>
        {back}
        {load.status === 404 ? (
          <EmptyState icon="box" heading="Workspace not found">
            No workspace <code>{wsKey}</code> in namespace <code>{ns}</code>.
          </EmptyState>
        ) : (
          <EmptyState icon="alert" tone="error" heading="Couldn't load workspace">
            {load.text}
          </EmptyState>
        )}
      </>
    );
  }

  const { w } = load;
  const onDelete = async () => {
    if (!confirm(`Delete workspace "${w.key}"? Its box is destroyed.`)) {
      return;
    }
    try {
      await api.deleteWorkspace(ns, w.key);
      navigate(href("/", ns));
    } catch (e) {
      setNotice(`Delete failed: ${errorText(e)}`);
    }
  };

  const lifecycle = async (action: "hibernate" | "resume") => {
    try {
      const updated =
        action === "hibernate"
          ? await api.hibernateWorkspace(ns, w.key)
          : await api.resumeWorkspace(ns, w.key);
      setNotice("");
      setLoad({
        kind: "ok",
        w: updated,
      });
    } catch (e) {
      setNotice(`${action === "hibernate" ? "Hibernate" : "Resume"} failed: ${errorText(e)}`);
    }
  };

  const when = (iso: string) => new Date(iso).toLocaleString();
  return (
    <>
      <div className="detail-head">
        {back}
        <div className="title-row">
          <h1>{w.key}</h1>
          <Badge state={w.state} />
          {status ? (
            <span className={`pill tone-${messageTone[status]}`}>
              <span
                className={`dot tone-${messageTone[status]}${status === "running" ? " dot-live" : ""}`}
                aria-hidden="true"
              />
              {status}
            </span>
          ) : null}
          <div className="spacer" />
          {editing ? null : (
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {w.state === "ready" ? (
            <button type="button" className="btn" onClick={() => lifecycle("hibernate")}>
              Hibernate
            </button>
          ) : null}
          {w.state === "hibernated" ? (
            <button type="button" className="btn" onClick={() => lifecycle("resume")}>
              Resume
            </button>
          ) : null}
          <button type="button" className="btn danger" onClick={onDelete}>
            Delete
          </button>
        </div>
        <p className="subline">
          Namespace {ns}
          <span className="sep">·</span>
          Created {shortRelative(w.createdAt)}
        </p>
      </div>
      {notice ? <Banner>{notice}</Banner> : null}
      {w.error ? (
        <Banner>
          {w.error.title}
          {w.error.detail ? `: ${w.error.detail}` : ""}
        </Banner>
      ) : null}
      {editing ? (
        <EditWorkspaceForm
          ns={ns}
          w={w}
          onDone={(updated) => {
            setEditing(false);
            if (updated) {
              setLoad({
                kind: "ok",
                w: updated,
              });
            }
          }}
        />
      ) : (
        <details className="ws-details">
          <summary>Details</summary>
          <div className="stats">
            <Stat label="Created" value={shortRelative(w.createdAt)} sub={when(w.createdAt)} />
            <Stat
              label="Last active"
              value={shortRelative(w.lastActiveAt)}
              sub={when(w.lastActiveAt)}
            />
            <Stat label="Expires" value={shortRelative(w.expiresAt)} sub={when(w.expiresAt)} />
            <Stat label="TTL" value={w.ttl} sub="idle time before expiry" />
            <Stat label="Pending" value={w.pendingMessages} sub="messages" />
          </div>
          <div className="info-grid">
            <InfoCell label="Image">
              <span className="mono">{w.image}</span>
            </InfoCell>
            <InfoCell label="Labels">
              {Object.keys(w.labels).length ? (
                <LabelChips labels={w.labels} />
              ) : (
                <span className="faint">none</span>
              )}
            </InfoCell>
          </div>
        </details>
      )}
      <Conversation
        ns={ns}
        wsKey={w.key}
        waking={w.state === "resuming" || w.state === "hibernated"}
        onStatus={setStatus}
      />
    </>
  );
};
