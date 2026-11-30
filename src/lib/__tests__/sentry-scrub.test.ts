import { afterEach, describe, expect, it, vi } from "vitest";
import { FILTERED, redactSecretParams, scrubEvent, type ScrubbableEvent } from "../sentry-scrub";

const TOKEN = "f".repeat(64);

const { init } = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ init, captureRouterTransitionStart: () => {} }));

describe("redactSecretParams", () => {
  it.each([
    [`https://gtp.test/api/flags/staff?token=${TOKEN}`, `https://gtp.test/api/flags/staff?token=${FILTERED}`],
    [`/api/flags/staff?token=${TOKEN}&next=/daily`, `/api/flags/staff?token=${FILTERED}&next=/daily`],
    [`/x?a=1&token=${TOKEN}#frag`, `/x?a=1&token=${FILTERED}#frag`],
    [`/x?a=1&TOKEN=${TOKEN}`, `/x?a=1&TOKEN=${FILTERED}`],
    [`token=${TOKEN}`, `token=${FILTERED}`], // bare query_string
    [`?token=${TOKEN}`, `?token=${FILTERED}`], // url.query span attribute
    [`/x?token=a&token=b`, `/x?token=${FILTERED}&token=${FILTERED}`],
    [`GET /api/flags/staff?token=${TOKEN}`, `GET /api/flags/staff?token=${FILTERED}`],
  ])("%s", (input, expected) => {
    expect(redactSecretParams(input)).toBe(expected);
    expect(redactSecretParams(input)).not.toContain(TOKEN);
  });

  it("leaves other params, look-alike names and non-strings alone", () => {
    expect(redactSecretParams("/x?mytoken=1&token_type=2&tokens=3")).toBe("/x?mytoken=1&token_type=2&tokens=3");
    expect(redactSecretParams("/api/games/abc?round=2")).toBe("/api/games/abc?round=2");
    expect(redactSecretParams("")).toBe("");
    expect(redactSecretParams(undefined)).toBeUndefined();
    expect(redactSecretParams(42)).toBe(42);
  });
});

describe("scrubEvent", () => {
  it("strips request body, cookies and headers (pre-existing behaviour)", () => {
    const event: ScrubbableEvent = {
      request: { url: "/api/score", data: { gameId: "g1" }, cookies: { a: "b" }, headers: { cookie: "a=b" } },
    };
    expect(scrubEvent(event)).toEqual({ request: { url: "/api/score" } });
  });

  it("redacts token in request.url and every query_string shape", () => {
    const asString = scrubEvent({
      request: { url: `https://gtp.test/api/flags/staff?token=${TOKEN}`, query_string: `token=${TOKEN}&x=1` },
    });
    expect(asString.request).toEqual({
      url: `https://gtp.test/api/flags/staff?token=${FILTERED}`,
      query_string: `token=${FILTERED}&x=1`,
    });

    const asObject = scrubEvent({ request: { query_string: { token: TOKEN, Token: TOKEN, x: "1" } } });
    expect(asObject.request?.query_string).toEqual({ token: FILTERED, Token: FILTERED, x: "1" });

    const asPairs = scrubEvent({ request: { query_string: [["token", TOKEN], ["x", "1"]] } });
    expect(asPairs.request?.query_string).toEqual([["token", FILTERED], ["x", "1"]]);
  });

  it("redacts ?token= in the transaction name, breadcrumbs and span data", () => {
    const event = scrubEvent({
      transaction: `GET /api/flags/staff?token=${TOKEN}`,
      breadcrumbs: [
        { message: `navigating to /api/flags/staff?token=${TOKEN}` },
        { data: { from: "/", to: `/api/flags/staff?token=${TOKEN}` } },
        { data: { url: `/api/flags/staff?token=${TOKEN}`, method: "GET", status_code: 200 } },
      ],
      contexts: { trace: { data: { "url.full": `https://gtp.test/api/flags/staff?token=${TOKEN}`, "url.query": `?token=${TOKEN}`, "http.status_code": 200 } } },
      spans: [
        { description: `GET /api/flags/staff?token=${TOKEN}`, data: { "http.target": `/api/flags/staff?token=${TOKEN}`, token: TOKEN } },
      ],
    });
    expect(JSON.stringify(event)).not.toContain(TOKEN);
    expect(event.transaction).toBe(`GET /api/flags/staff?token=${FILTERED}`);
    expect(event.breadcrumbs?.[2]?.data).toEqual({ url: `/api/flags/staff?token=${FILTERED}`, method: "GET", status_code: 200 });
    expect(event.contexts?.trace?.data).toMatchObject({ "http.status_code": 200, "url.query": `?token=${FILTERED}` });
    expect(event.spans?.[0]?.data).toEqual({ "http.target": `/api/flags/staff?token=${FILTERED}`, token: FILTERED });
  });

  it("returns the same event object, passes null through and tolerates odd shapes", () => {
    const event: ScrubbableEvent = { request: { url: "/" } };
    expect(scrubEvent(event)).toBe(event);
    expect(scrubEvent(null)).toBeNull();
    expect(scrubEvent({})).toEqual({});
    const odd = { breadcrumbs: [null, { data: "str" }], spans: [null], contexts: { trace: { data: [1] } } };
    expect(() => scrubEvent(odd as unknown as ScrubbableEvent)).not.toThrow();
  });
});

describe("Sentry init wiring", () => {
  afterEach(() => {
    init.mockReset();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // Behavioural check: whatever the init options install must redact the token.
  function expectScrubbingHooks(options: unknown) {
    const opts = options as Record<string, (e: ScrubbableEvent) => ScrubbableEvent>;
    for (const hook of ["beforeSend", "beforeSendTransaction"]) {
      expect(typeof opts[hook], hook).toBe("function");
      const out = opts[hook]({
        request: { url: `/api/flags/staff?token=${TOKEN}`, query_string: `token=${TOKEN}`, cookies: { gtp_staff: "v1" } },
      });
      expect(JSON.stringify(out), hook).not.toContain(TOKEN);
      expect(out.request?.cookies, hook).toBeUndefined();
    }
  }

  it.each(["nodejs", "edge"])("instrumentation.ts (%s) installs the scrubber for errors and transactions", async (runtime) => {
    vi.stubEnv("NEXT_RUNTIME", runtime);
    const { register } = await import("../../../instrumentation");
    await register();
    expect(init).toHaveBeenCalledTimes(1);
    expectScrubbingHooks(init.mock.calls[0][0]);
  });

  it("instrumentation-client.ts installs the scrubber for errors and transactions", async () => {
    await import("../../../instrumentation-client");
    expect(init).toHaveBeenCalledTimes(1);
    expectScrubbingHooks(init.mock.calls[0][0]);
  });
});
