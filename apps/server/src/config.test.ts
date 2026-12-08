import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";

describe("parseConfig", () => {
  it("parses namespaces with inline box settings and defaults", () => {
    expect(
      parseConfig({
        namespaces: {
          github: {
            box: {
              type: "docker",
              image: "alpine:3",
            },
            defaultTtl: "7d",
            idleTimeout: "10m",
            labels: {
              team: "x",
            },
          },
          dev: {
            box: {
              type: "fake",
            },
          },
        },
      }),
    ).toEqual([
      {
        name: "github",
        box: {
          type: "docker",
          image: "alpine:3",
        },
        defaultTtl: "P7D",
        idleTimeout: "PT10M",
        labels: {
          team: "x",
        },
      },
      {
        name: "dev",
        box: {
          type: "fake",
          image: "fake",
        },
        defaultTtl: "P14D",
        idleTimeout: "PT15M",
        labels: {},
      },
    ]);
  });

  it("disables idle hibernation with 0, never or a zero duration", () => {
    const idle = (idleTimeout: string) =>
      parseConfig({
        namespaces: {
          a: {
            box: {
              type: "fake",
            },
            idleTimeout,
          },
        },
      })[0]?.idleTimeout;
    expect(idle("0")).toBeNull();
    expect(idle("never")).toBeNull();
    expect(idle("PT0S")).toBeNull();
    expect(idle("PT1H")).toBe("PT1H");
    expect(() => idle("soon")).toThrow();
  });

  it("accepts ISO and shorthand time ttls", () => {
    const ttl = (defaultTtl: string) =>
      parseConfig({
        namespaces: {
          a: {
            box: {
              type: "fake",
            },
            defaultTtl,
          },
        },
      })[0]?.defaultTtl;
    expect(ttl("12h")).toBe("PT12H");
    expect(ttl("P1DT2H")).toBe("P1DT2H");
  });

  it.each([
    [
      "an unknown box type",
      {
        namespaces: {
          a: {
            box: {
              type: "vm",
              image: "x",
            },
          },
        },
      },
    ],
    [
      "a docker box without an image",
      {
        namespaces: {
          a: {
            box: {
              type: "docker",
            },
          },
        },
      },
    ],
    [
      "an unknown box setting",
      {
        namespaces: {
          a: {
            box: {
              type: "docker",
              image: "x",
              cpus: 2,
            },
          },
        },
      },
    ],
    [
      "an aca-sandbox box with an unsupported size",
      {
        namespaces: {
          a: {
            box: {
              type: "aca-sandbox",
              image: "img",
              subscription: "s",
              resourceGroup: "rg",
              region: "westus2",
              sandboxGroup: "g",
              cpu: "2",
              memory: "8Gi",
            },
          },
        },
      },
    ],
    [
      "an invalid ttl",
      {
        namespaces: {
          a: {
            box: {
              type: "fake",
            },
            defaultTtl: "a week",
          },
        },
      },
    ],
    [
      "an invalid namespace name",
      {
        namespaces: {
          Bad_Name: {
            box: {
              type: "fake",
            },
          },
        },
      },
    ],
    [
      "no namespaces",
      {
        namespaces: {},
      },
    ],
  ])("rejects %s", (_, raw) => {
    expect(() => parseConfig(raw)).toThrow(/Invalid workspaces config/);
  });

  it("resolves a GitHub App private key through readSecret", () => {
    const [ns] = parseConfig(
      {
        namespaces: {
          a: {
            box: {
              type: "fake",
            },
            copilot: {
              githubApp: {
                appId: 1,
                privateKey: {
                  env: "KEY",
                },
                installation: {
                  owner: "acme",
                },
              },
            },
          },
        },
      },
      (ref) => ("env" in ref ? `pem:${ref.env}` : ""),
    );
    expect(ns?.copilot?.githubApp).toEqual({
      appId: 1,
      privateKey: "pem:KEY",
      installation: {
        owner: "acme",
      },
    });
  });
});
