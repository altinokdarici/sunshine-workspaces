import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { DetailPage } from "./DetailPage.js";
import { ListPage } from "./ListPage.js";
import { href, matchRoute, nsOf, useLocation } from "./router.js";
import { TopBar } from "./TopBar.js";
import { EmptyState, Link } from "./ui.js";
import "./styles.css";

const App = () => {
  const url = useLocation();
  const ns = nsOf(url);
  const route = matchRoute(url.pathname);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll to top on page change only
  useEffect(
    () => scrollTo(0, 0),
    [
      url.pathname,
    ],
  );
  return (
    <>
      <TopBar url={url} ns={ns} />
      <main className="page">
        {route.name === "list" ? (
          <ListPage key={ns} ns={ns} url={url} />
        ) : route.name === "detail" ? (
          <DetailPage key={`${ns}/${route.key}`} ns={ns} wsKey={route.key} />
        ) : (
          <EmptyState icon="box" heading="Page not found">
            Nothing at <code>{url.pathname}</code>.{" "}
            <Link to={href("/", ns)}>Back to workspaces</Link>
          </EmptyState>
        )}
      </main>
    </>
  );
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
