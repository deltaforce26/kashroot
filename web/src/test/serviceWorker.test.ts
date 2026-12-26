/**
 * Guard for the fail-safe rule at the service-worker layer.
 *
 * `POST /v1/search` and `POST /v1/restaurants/{id}` are the only endpoints that
 * return a Layer 1 verdict. If the service worker ever serves one of those from a
 * cache, the app renders a full, undecorated MATCH out of evidence that may have
 * been revoked hours earlier — no banner, no doubt, no way for the user to tell.
 * That is the exact inversion of "doubt → UNKNOWN, never doubt → MATCH".
 *
 * These tests fail if anyone gives a verdict-bearing POST a caching handler — which
 * is what adding `method: "POST"` to the NetworkFirst rule would do.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_URL_PATTERN,
  API_RUNTIME_CACHING,
  API_URL_PATTERN,
  CACHING_HANDLERS,
  PUBLIC_RESTAURANT_URL_PATTERN,
  ruleFor,
  type RuntimeCachingRule,
} from "../pwa/runtimeCaching";

/** Every path whose response carries a kashrut verdict, with the method it uses. */
const VERDICT_ENDPOINTS: { path: string; method: RuntimeCachingRule["method"] }[] = [
  { path: "/v1/search", method: "POST" },
  { path: "/v1/restaurants/9d4f3a7c-0000-4000-8000-000000000001", method: "POST" },
  { path: "/api/v1/search", method: "POST" },
];

describe("service worker runtime caching", () => {
  it("matches the endpoints it claims to govern, so the guard is not vacuous", () => {
    for (const endpoint of VERDICT_ENDPOINTS) {
      expect(API_URL_PATTERN.test(endpoint.path)).toBe(true);
    }
  });

  it("never serves a verdict-bearing response from a cache", () => {
    for (const endpoint of VERDICT_ENDPOINTS) {
      const rule = ruleFor(endpoint.path, endpoint.method);
      // No rule at all is acceptable — Workbox then leaves the request alone.
      if (!rule) continue;
      expect(
        CACHING_HANDLERS.includes(rule.handler),
        `${endpoint.method} ${endpoint.path} would be served by "${rule.handler}"; ` +
          "a cached kashrut verdict may be revoked evidence and must never be shown",
      ).toBe(false);
    }
  });

  /**
   * The profile-free facts endpoint is a GET with no verdict in it, but a
   * certificate's stored state and expiry are kashrut facts and a revocation must
   * show the moment it is published — so it is excluded from the GET cache by name.
   */
  it("never caches the public restaurant facts, the one GET that carries certificate state", () => {
    const rule = ruleFor("/v1/restaurants/9d4f3a7c-0000-4000-8000-000000000001", "GET");
    expect(rule?.handler).toBe("NetworkOnly");
    // …while the certifier list, which carries none, is still served from cache.
    expect(ruleFor("/v1/certifiers", "GET")?.handler).toBe("NetworkFirst");
  });

  /**
   * The landing page's directory is the other cacheable GET: restaurant names,
   * addresses and certifier names, with no certificate state in it. It falls under
   * the generic GET rule rather than a rule of its own — asserted so that stays a
   * decision, and so a future path-scoped exclusion cannot catch it by accident.
   */
  it("serves the landing directory from the short-lived GET cache, like the certifier list", () => {
    expect(ruleFor("/v1/directory", "GET")?.handler).toBe("NetworkFirst");
    expect(ruleFor("/v1/directory", "GET")).toBe(ruleFor("/v1/certifiers", "GET"));
  });

  it("declares the POST rule explicitly rather than relying on Workbox's GET default", () => {
    const post = API_RUNTIME_CACHING.find((rule) => rule.method === "POST");
    expect(post, "POST must be routed explicitly, not left to a default").toBeDefined();
    expect(post?.handler).toBe("NetworkOnly");
    expect(post?.options?.cacheName).toBeUndefined();
  });

  it("gives every API rule an explicit method, so no rule silently widens", () => {
    for (const rule of API_RUNTIME_CACHING) {
      expect(rule.method, `rule "${rule.handler}" has no explicit method`).toBeDefined();
    }
  });

  it("caches only GET, and only briefly", () => {
    const cached = API_RUNTIME_CACHING.filter((rule) => CACHING_HANDLERS.includes(rule.handler));
    expect(cached.length).toBeGreaterThan(0);
    for (const rule of cached) {
      expect(rule.method).toBe("GET");
      const maxAge = rule.options?.expiration?.maxAgeSeconds ?? Infinity;
      expect(maxAge).toBeLessThanOrEqual(60 * 60 * 6);
    }
  });

  /**
   * Google Places enrichment (`GET /v1/restaurants/{id}/places` and
   * `GET /v1/restaurants/{id}/photos/{index}`) needed no new rule: both paths
   * already fall under `PUBLIC_RESTAURANT_URL_PATTERN`, which routes every GET
   * under `/v1/restaurants/` to `NetworkOnly`. Photos are never cached because the
   * redirect target is a short-lived Google URL, not a stable one worth storing;
   * hours are never cached for the same reason the profile-free facts are not — a
   * revocation or an hours change must show the moment it is published.
   */
  it("routes the places endpoint and the photo redirect through the same NetworkOnly rule", () => {
    const placesPath = "/v1/restaurants/9d4f3a7c-0000-4000-8000-000000000001/places";
    const photoPath = "/v1/restaurants/9d4f3a7c-0000-4000-8000-000000000001/photos/0";
    expect(PUBLIC_RESTAURANT_URL_PATTERN.test(placesPath)).toBe(true);
    expect(PUBLIC_RESTAURANT_URL_PATTERN.test(photoPath)).toBe(true);
    expect(ruleFor(placesPath, "GET")?.handler).toBe("NetworkOnly");
    expect(ruleFor(photoPath, "GET")?.handler).toBe("NetworkOnly");
  });

  /**
   * An account answer in a cache would outlive a sign-out on a shared device. Workbox
   * tests a RegExp against the full URL, so that form is asserted next to the path.
   */
  it("never caches anything under /v1/me or /v1/auth, by path or by full URL", () => {
    const paths = ["/v1/me", "/v1/me/data", "/v1/me/profile", "/v1/me/lists", "/v1/auth/google"];
    for (const at of paths) {
      for (const url of [at, `https://kashroot.app${at}`, `${at}?x=1`]) {
        for (const method of ["GET", "POST", "PUT", "DELETE"] as const) {
          expect(ruleFor(url, method)?.handler, `${method} ${url}`).toBe("NetworkOnly");
          expect(ruleFor(url, method)?.urlPattern).toBe(ACCOUNT_URL_PATTERN);
        }
      }
    }
    for (const other of ["/v1/menus", "/v1/certifiers", "/v1/authors", "/me"]) {
      expect(ACCOUNT_URL_PATTERN.test(other), other).toBe(false);
    }
  });

  /**
   * The rules are only testable while they live in the data module. A literal array
   * back inside `vite.config.ts` would be invisible to every assertion above.
   */
  it("keeps the rules in the tested module rather than inline in the build config", () => {
    const config = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../../vite.config.ts"),
      "utf8",
    );
    expect(config).toMatch(/runtimeCaching:\s*API_RUNTIME_CACHING/);
    // …and nothing declares a handler or a method inline alongside it.
    expect(config).not.toMatch(/handler:\s*["']/);
    expect(config).not.toMatch(/method:\s*["']/);
  });
});
