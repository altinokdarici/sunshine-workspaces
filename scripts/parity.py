#!/usr/bin/env python3
"""Black-box parity: runs one HTTP scenario against two servers and diffs the responses.

Usage: parity.py <base-url-a> <base-url-b>
Ids, timestamps and box tokens are normalized; status, content-type and body must match.
"""

import json
import re
import sys
import time
import urllib.error
import urllib.request

NS = "/api/v1/namespaces"
WS = NS + "/dev/workspaces"
INTERNAL = "/internal/v1/namespaces/dev/workspaces/w1"

UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z")
MSGID = re.compile(r"\d{15}-\d{6}-[0-9a-f]{8}")
DURATION = re.compile(r"\"(durationMs|p50Ms|maxMs|runningMs|hibernatedMs|wallMs|activeMs|queueMs)\":\d+")
DAY = re.compile(r"\"\d{4}-\d{2}-\d{2}\"")


def call(base, method, path, body=None, headers=None, raw=None):
    data = raw.encode() if raw is not None else (json.dumps(body).encode() if body is not None else None)
    h = dict(headers or {})
    if data is not None:
        h.setdefault("content-type", "application/json")
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        res = urllib.request.urlopen(req, timeout=30)
    except urllib.error.HTTPError as e:
        res = e
    text = res.read().decode("utf-8", "replace")
    return {
        "status": res.status,
        "content-type": res.headers.get("content-type"),
        "cache-control": res.headers.get("cache-control"),
        "body": text,
    }


def normalize(r):
    body = r["body"]
    body = UUID.sub("<uuid>", body)
    body = MSGID.sub("<id>", body)
    body = DURATION.sub(lambda m: '"%s":<ms>' % m.group(1), body)
    body = ISO.sub("<time>", body)
    body = DAY.sub('"<day>"', body)
    if body.lstrip().lower().startswith("<!doctype"):
        body = "<html %d bytes>" % len(body)
    return {**r, "body": body}


def scenario():
    big = "x" * 100_001
    return [
        ("GET", NS, None),
        ("GET", NS + "?limit=1", None),
        ("GET", NS + "?limit=0", None),
        ("GET", NS + "?limit=abc", None),
        ("GET", NS + "?limit=1e20", None),
        ("GET", NS + "?limit=1.5", None),
        ("GET", NS + "?cursor=zzz", None),
        ("GET", NS + "/dev", None),
        ("GET", NS + "/de%76", None),
        ("GET", NS + "/nope", None),
        ("GET", NS + "/dev/metrics", None),
        ("GET", NS + "/dev/metrics?days=7", None),
        ("GET", NS + "/dev/metrics?days=5", None),
        ("GET", NS + "/dev/metrics?days=abc", None),
        ("GET", NS + "/nope/metrics", None),
        ("POST", WS + "/w1", {}),
        ("POST", WS + "/w1", {}),
        ("POST", WS + "/w2", {"ttl": "PT1H", "labels": {"team": "x"}}),
        ("POST", WS + "/w3", {"ttl": "nope"}),
        ("POST", WS + "/w3", {"labels": {"a": 1}}),
        ("POST", WS + "/w3", []),
        ("POST", WS + "/w3", None, None, "not json"),
        ("POST", WS + "/Bad_Key!", {}),
        ("POST", NS + "/nope/workspaces/w1", {}),
        ("GET", WS, None),
        ("GET", WS + "?limit=1", None),
        ("GET", WS + "?limit=500", None),
        ("GET", WS + "?label=team=x", None),
        ("GET", WS + "?label=team%3Dx&label=a=b", None),
        ("GET", WS + "?label=bad", None),
        ("GET", WS + "?state=ready", None),
        ("GET", WS + "?state=nope", None),
        ("GET", WS + "?prefix=w2", None),
        ("GET", NS + "/nope/workspaces", None),
        ("GET", WS + "/w1", None),
        ("GET", WS + "/zz", None),
        ("PUT", WS + "/w1", {"ttl": "PT2H"}),
        ("PUT", WS + "/w1", {"labels": {"a": "b"}}),
        ("PUT", WS + "/w1", {"ttl": 5}),
        ("PUT", WS + "/zz", {}),
        ("GET", WS + "/w1/metrics", None),
        ("GET", WS + "/zz/metrics", None),
        ("POST", WS + "/w1/messages", {"text": "hi"}),
        ("POST", WS + "/w1/messages", {}),
        ("POST", WS + "/w1/messages", {"text": ""}),
        ("POST", WS + "/w1/messages", {"text": big}),
        ("POST", WS + "/zz/messages", {"text": "hi"}),
        ("GET", WS + "/w1/messages", None),
        ("GET", WS + "/zz/messages", None),
        ("GET", WS + "/w1/session", None),
        ("GET", WS + "/w1/session?offset=-1", None),
        ("GET", WS + "/w1/session?offset=abc", None),
        ("GET", WS + "/w1/session?offset=Infinity", None),
        ("GET", WS + "/zz/session", None),
        ("POST", WS + "/w2/hibernate", None),
        ("SLEEP", 1.0, None),
        ("GET", WS + "/w2", None),
        ("POST", WS + "/w2/hibernate", None),
        ("POST", WS + "/w2/resume", None),
        ("SLEEP", 1.0, None),
        ("GET", WS + "/w2", None),
        ("POST", WS + "/w2/resume", None),
        ("POST", WS + "/zz/hibernate", None),
        ("POST", WS + "/zz/resume", None),
        ("GET", INTERNAL + "/messages/next", None),
        ("GET", INTERNAL + "/messages/next", None, {"authorization": "Bearer nope"}),
        ("POST", INTERNAL + "/events", {"offset": 0, "lines": []}),
        ("POST", INTERNAL + "/messages/m/result", {"answer": "a"}),
        ("POST", INTERNAL + "/messages/m/heartbeat", None),
        ("GET", INTERNAL + "/messages/m/github-token", None),
        ("GET", INTERNAL + "/nope", None),
        ("GET", "/internal/v1/namespaces/dev/workspaces/zz/messages/next", None),
        ("GET", "/internal/v1/nope", None),
        ("GET", "/internal/nope", None),
        ("DELETE", WS + "/w1", None),
        ("DELETE", WS + "/w1", None),
        ("GET", WS + "/w1", None),
        ("GET", WS + "/w1/messages", None),
        ("DELETE", NS, None),
        ("PATCH", WS + "/w2", {}),
        ("GET", "/api/v1", None),
        ("GET", "/api/nope", None),
        ("GET", "/", None),
        ("GET", "/some/client/route", None),
        ("GET", "/index.html", None),
        ("POST", "/", None),
        ("POST", "/index.html", None),
        ("GET", "/static/../index.html", None),
        ("GET", "/static/missing.js", None),
        ("GET", NS + "/dev/metrics", None),
        ("GET", WS, None),
    ]


def main():
    a, b = sys.argv[1], sys.argv[2]
    failures = 0
    for i, step in enumerate(scenario()):
        method, path = step[0], step[1]
        if method == "SLEEP":
            time.sleep(path)
            continue
        body = step[2]
        headers = step[3] if len(step) > 3 else None
        raw = step[4] if len(step) > 4 else None
        ra = normalize(call(a, method, path, body, headers, raw))
        rb = normalize(call(b, method, path, body, headers, raw))
        label = "%3d %s %s" % (i, method, path[:80])
        if ra == rb:
            print("ok  ", label, ra["status"])
        else:
            failures += 1
            print("DIFF", label)
            for k in ra:
                if ra[k] != rb[k]:
                    print("   %s:\n     a: %s\n     b: %s" % (k, str(ra[k])[:600], str(rb[k])[:600]))
    print("%d differences" % failures)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
