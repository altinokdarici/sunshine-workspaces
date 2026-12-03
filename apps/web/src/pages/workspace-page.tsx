import type { Workspace } from "@workspaces/contract";
import { useEffect, useState } from "react";
import { api, errorText, isApiError } from "../api-client.js";
import { Badge } from "../components/badge.js";
import { Banner } from "../components/banner.js";
import { EditWorkspaceForm } from "../components/edit-workspace-form.js";
import { EmptyState } from "../components/empty-state.js";
import { FieldRow } from "../components/field-row.js";
import { Icon } from "../components/icon.js";
import { LabelChips } from "../components/label-chips.js";
import { Link } from "../components/link.js";
import { RelativeTime } from "../components/relative-time.js";
import { SkeletonRows } from "../components/skeleton-rows.js";
import { href, navigate } from "../lib/router.js";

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

  const back = (
    <Link to={href("/", ns)} className="back">
      <Icon name="back" size={14} />
      Workspaces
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
          <EmptyState icon="alert" heading="Couldn't load workspace">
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

  return (
    <>
      {back}
      {notice ? <Banner>{notice}</Banner> : null}
      {w.error ? (
        <Banner>
          {w.error.title}
          {w.error.detail ? `: ${w.error.detail}` : ""}
        </Banner>
      ) : null}
      <div className="page-head">
        <h1 className="mono key-title">{w.key}</h1>
        <Badge state={w.state} />
        <div className="spacer" />
        {editing ? null : (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        <button type="button" className="btn danger" onClick={onDelete}>
          Delete
        </button>
      </div>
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
        <dl className="card fields">
          <FieldRow label="Image">
            <span className="mono">{w.image}</span>
          </FieldRow>
          <FieldRow label="TTL">
            <span className="mono">{w.ttl}</span>
          </FieldRow>
          <FieldRow label="Labels">
            {Object.keys(w.labels).length ? (
              <LabelChips labels={w.labels} />
            ) : (
              <span className="muted">none</span>
            )}
          </FieldRow>
          <FieldRow label="Created">
            <RelativeTime iso={w.createdAt} />
          </FieldRow>
          <FieldRow label="Last active">
            <RelativeTime iso={w.lastActiveAt} />
          </FieldRow>
          <FieldRow label="Expires">
            <RelativeTime iso={w.expiresAt} />
          </FieldRow>
          <FieldRow label="Pending messages">{w.pendingMessages}</FieldRow>
        </dl>
      )}
    </>
  );
};
