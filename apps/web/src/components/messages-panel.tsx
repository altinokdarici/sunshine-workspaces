import type { Message, MessageStatus } from "@workspaces/contract";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api-client.js";
import { shortRelative } from "../lib/format.js";
import { Field } from "./field.js";

const tone: Record<MessageStatus, string> = {
  queued: "queued",
  running: "running",
  done: "ok",
  failed: "fail",
};

export const MessagesPanel = ({ ns, wsKey }: { ns: string; wsKey: string }) => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(
    () =>
      api
        .listMessages(ns, wsKey)
        .then((list) => setMessages(list.items))
        .catch((e) => setError(errorText(e))),
    [
      ns,
      wsKey,
    ],
  );

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [
    refresh,
  ]);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!text.trim()) {
      return;
    }
    setSending(true);
    setError("");
    try {
      await api.sendMessage(ns, wsKey, text);
      setText("");
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="messages">
      <h2>Messages</h2>
      <form className="card form" onSubmit={onSubmit}>
        <Field label="Message">
          <textarea
            name="text"
            value={text}
            placeholder="Ask the agent…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </Field>
        {error ? (
          <div className="form-error" role="alert">
            {error}
          </div>
        ) : null}
        <div className="form-actions">
          <button type="submit" className="btn primary" disabled={sending || !text.trim()}>
            Send
          </button>
        </div>
      </form>
      {messages.length ? (
        <div className="card">
          {messages.map((m) => (
            <div key={m.id} className="message">
              <div className="message-head">
                <span className={`pill tone-${tone[m.status]}`}>{m.status}</span>
                <span className="faint">{shortRelative(m.createdAt)}</span>
              </div>
              <div className="message-text">{m.text}</div>
              {m.answer !== undefined ? <pre className="message-answer">{m.answer}</pre> : null}
              {m.error ? <pre className="message-answer message-error">{m.error}</pre> : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="faint">No messages yet.</p>
      )}
    </section>
  );
};
