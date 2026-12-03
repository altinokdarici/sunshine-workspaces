import { detailView } from "./detail.js";
import { h } from "./h.js";
import { listView, type View } from "./list.js";
import { currentNs, href, link, matchRoute, onNavigate } from "./router.js";
import { topBar } from "./topbar.js";
import { emptyState } from "./ui.js";

const root = document.getElementById("app") as HTMLElement;
const outlet = h("div", {
  class: "outlet",
});
root.replaceChildren(topBar(), outlet);

let current: View | undefined;

const render = () => {
  current?.dispose();
  const route = matchRoute(location.pathname);
  const ns = currentNs();
  if (route.name === "list") {
    current = listView(ns);
  } else if (route.name === "detail") {
    current = detailView(ns, route.key);
  } else {
    current = {
      el: h(
        "main",
        {
          class: "page",
        },
        emptyState("box", "Page not found", [
          "Nothing at ",
          h("code", null, location.pathname),
          ". ",
          link(href("/", ns), "Back to workspaces"),
        ]),
      ),
      dispose: () => {},
    };
  }
  outlet.replaceChildren(current.el);
  scrollTo(0, 0);
};

onNavigate(render);
render();
