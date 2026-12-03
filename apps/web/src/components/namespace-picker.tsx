import { useEffect, useState } from "react";
import { api } from "../api-client.js";
import { href, navigate } from "../lib/router.js";

export const NamespacePicker = ({ ns }: { ns: string }) => {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    api
      .listNamespaces()
      .then((list) => setNames(list.items.map((n) => n.name)))
      .catch(() => {});
  }, []);
  const options = names.includes(ns)
    ? names
    : [
        ns,
        ...names,
      ];
  return (
    <label className="ns-picker" title="Namespace">
      <span className="ns-prefix">ns</span>
      <select
        aria-label="Namespace"
        value={ns}
        onChange={(e) => navigate(href("/", e.target.value))}
      >
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
};
