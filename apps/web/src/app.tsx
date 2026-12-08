import { useEffect } from "react";
import { TopBar } from "./components/top-bar.js";
import { useLocation } from "./hooks/use-location.js";
import { daysOf, matchRoute, nsOf } from "./lib/router.js";
import { NamespacePage } from "./pages/namespace-page.js";
import { NamespacesPage } from "./pages/namespaces-page.js";
import { NotFoundPage } from "./pages/not-found-page.js";
import { WorkspacePage } from "./pages/workspace-page.js";
import { WorkspacesPage } from "./pages/workspaces-page.js";

export const App = () => {
  const url = useLocation();
  const ns = nsOf(url);
  const route = matchRoute(url.pathname);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll to top on page change only
  useEffect(() => {
    // scrollTo may return a Promise in newer browsers; effects must not return it.
    scrollTo(0, 0);
  }, [
    url.pathname,
  ]);
  return (
    <>
      <TopBar ns={ns} section={route.name.startsWith("namespace") ? "namespaces" : "workspaces"} />
      <main className="page">
        {route.name === "list" ? (
          <WorkspacesPage key={ns} ns={ns} url={url} />
        ) : route.name === "detail" ? (
          <WorkspacePage key={`${ns}/${route.key}`} ns={ns} wsKey={route.key} />
        ) : route.name === "namespaces" ? (
          <NamespacesPage days={daysOf(url)} />
        ) : route.name === "namespace" ? (
          <NamespacePage key={route.ns} name={route.ns} days={daysOf(url)} />
        ) : (
          <NotFoundPage ns={ns} pathname={url.pathname} />
        )}
      </main>
    </>
  );
};
