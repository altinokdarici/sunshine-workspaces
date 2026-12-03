import type { Core } from "@workspaces/core";
import { Hono } from "hono";
import { namespaceRoutes } from "./namespaces.js";
import { workspaceRoutes } from "./workspaces.js";

export const createApp = (core: Core) =>
  new Hono()
    .basePath("/api/v1")
    .route("/", namespaceRoutes(core))
    .route("/", workspaceRoutes(core));
