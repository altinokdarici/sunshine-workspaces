import type { Core } from "@workspaces/core";
import { Hono } from "hono";
import { internalRoutes, messageRoutes } from "./messages.js";
import { namespaceRoutes } from "./namespaces.js";
import { workspaceRoutes } from "./workspaces.js";

export const createApp = (core: Core) =>
  new Hono()
    .basePath("/api/v1")
    .route("/", namespaceRoutes(core))
    .route("/", workspaceRoutes(core))
    .route("/", messageRoutes(core));

/** The agent host API. Served on its own listener when the box can't reach the public one. */
export const createInternalApp = (core: Core) =>
  new Hono().basePath("/internal/v1").route("/", internalRoutes(core));
