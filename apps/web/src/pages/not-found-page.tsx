import { EmptyState } from "../components/empty-state.js";
import { Link } from "../components/link.js";
import { href } from "../lib/router.js";

export const NotFoundPage = ({ ns, pathname }: { ns: string; pathname: string }) => (
  <EmptyState icon="box" heading="Page not found">
    Nothing at <code>{pathname}</code>. <Link to={href("/", ns)}>Back to workspaces</Link>
  </EmptyState>
);
