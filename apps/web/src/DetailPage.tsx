import type { Workspace } from "@workspaces/contract";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { api, errorText, isApiError } from "./api.js";
import { formatLabels, parseLabels, relativeTime } from "./format.js";
import { href, navigate } from "./router.js";
import { Badge, Banner, EmptyState, Field, Icon, LabelChips, Link, SkeletonRows } from "./ui.js";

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

const Time = ({ iso }: { iso: string }) => (
  <span title={iso}>
    {relativeTime(iso)}
    <span className="muted"> · {new Date(iso).toLocaleString()}</span>
  </span>
);

const Kv = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="kv">
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

const EditForm = ({
  ns,
  w,
  onDone,
}: {
  ns: string;
  w: Workspace;
  onDone: (w?: Workspace) => void;
}) => {
  const [error, setError] = useState("");
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const labels = parseLabels(String(data.get("labels") ?? ""));
    if (typeof labels === "string") {
      setError(labels);
      return;
    }
    try {
      onDone(
        await api.updateWorkspace(ns, w.key, {
          ttl: String(data.get("ttl") ?? "").trim(),
          labels,
        }),
      );
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <form className="card form" onSubmit={onSubmit}>
      <div className="form-grid">
        <Field label="TTL">
          <input name="ttl" defaultValue={w.ttl} />
        </Field>
        <Field label="Labels" hint="name=value, comma separated">
          <input name="labels" defaultValue={formatLabels(w.labels)} />
        </Field>
      </div>
      {error ? (
        <div className="form-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={() => onDone()}>
          Cancel
        </button>
        <button type="submit" className="btn primary">
          Save
        </button>
      </div>
    </form>
  );
};

export const DetailPage = ({ ns, wsKey }: { ns: string; wsKey: string }) => {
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
        <EditForm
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
          <Kv label="Image">
            <span className="mono">{w.image}</span>
          </Kv>
          <Kv label="TTL">
            <span className="mono">{w.ttl}</span>
          </Kv>
          <Kv label="Labels">
            {Object.keys(w.labels).length ? (
              <LabelChips labels={w.labels} />
            ) : (
              <span className="muted">none</span>
            )}
          </Kv>
          <Kv label="Created">
            <Time iso={w.createdAt} />
          </Kv>
          <Kv label="Last active">
            <Time iso={w.lastActiveAt} />
          </Kv>
          <Kv label="Expires">
            <Time iso={w.expiresAt} />
          </Kv>
          <Kv label="Pending messages">{w.pendingMessages}</Kv>
        </dl>
      )}
    </>
  );
};
