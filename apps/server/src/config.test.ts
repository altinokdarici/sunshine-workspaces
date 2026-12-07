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
        labels: {},
      },
    ]);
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
});
