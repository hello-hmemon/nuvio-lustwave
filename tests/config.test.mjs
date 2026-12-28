import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseConfig } from "../dist/config.js";
import { ConfigError } from "../dist/utils/errors.js";

test("parseConfig returns safe defaults matching .env.example", () => {
  const cfg = parseConfig({});
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.baseUrl, "http://127.0.0.1:3000");
  assert.equal(cfg.dataDir, path.resolve("./data"));
  assert.deepEqual(cfg.enabledProviders, []);
  assert.equal(cfg.enableProxy, false);
  assert.deepEqual(cfg.proxyAllowedHosts, []);
  assert.equal(cfg.proxySigningSecret, undefined);
  assert.equal(cfg.requestTimeoutMs, 10000);
  assert.equal(cfg.fanoutBudgetMs, 12000);
  assert.equal(cfg.cacheTtlMs, 300000);
  assert.equal(cfg.logLevel, "info");
  assert.deepEqual(cfg.warnings, []);
});

test("parseConfig supports LOG_LEVEL=silent and IPv6 loopback host", () => {
  const cfg = parseConfig({ HOST: "::1", PORT: "4567", LOG_LEVEL: "silent" });
  assert.equal(cfg.host, "::1");
  assert.equal(cfg.port, 4567);
  assert.equal(cfg.baseUrl, "http://[::1]:4567");
  assert.equal(cfg.logLevel, "silent");
  assert.deepEqual(cfg.warnings, []);
});

test("parseConfig warns on non-loopback host and wildcard missing BASE_URL", () => {
  const cfg = parseConfig({ HOST: "0.0.0.0" });
  assert.equal(cfg.warnings.length, 2);
});

test("parseConfig rejects invalid PORT, BASE_URL, ENABLE_PROXY, and LOG_LEVEL", () => {
  for (const badPort of ["0", "65536", "abc", "3.5", "-1"]) {
    assert.throws(() => parseConfig({ PORT: badPort }), ConfigError);
  }
  for (const badUrl of [
    "ftp://example.com",
    "http://user:pass@example.com",
    "http://example.com?token=1",
    "http://example.com#hash",
    "not-a-url",
  ]) {
    assert.throws(() => parseConfig({ BASE_URL: badUrl }), ConfigError);
  }
  for (const badBool of ["1", "yes", "TRUE1"]) {
    assert.throws(() => parseConfig({ ENABLE_PROXY: badBool }), ConfigError);
  }
  assert.throws(() => parseConfig({ LOG_LEVEL: "verbose" }), ConfigError);
});

test("parseConfig strips trailing slash on valid BASE_URL", () => {
  const cfg = parseConfig({ BASE_URL: "https://addon.example.com/" });
  assert.equal(cfg.baseUrl, "https://addon.example.com");
});

test("parseConfig enforces M1 fail-fast guards and never echoes secrets", () => {
  const secretValue = "super-secret-value-12345";
  assert.throws(
    () =>
      parseConfig({
        ENABLE_PROXY: "true",
        PROXY_SIGNING_SECRET: secretValue,
        ENABLED_PROVIDERS: "hentaverse",
      }),
    (err) => {
      assert.ok(err instanceof ConfigError);
      assert.ok(!err.message.includes(secretValue));
      assert.ok(err.issues.some((i) => i.key === "ENABLE_PROXY"));
      assert.ok(err.issues.some((i) => i.key === "ENABLED_PROVIDERS"));
      assert.ok(err.issues.some((i) => i.key === "PROXY_ALLOWED_HOSTS"));
      assert.ok(err.issues.some((i) => i.key === "PROXY_SIGNING_SECRET"));
      for (const issue of err.issues) {
        assert.ok(!issue.message.includes(secretValue));
      }
      return true;
    },
  );
});

test("parseConfig validates timeout invariants and CACHE_TTL_MS", () => {
  assert.throws(
    () => parseConfig({ REQUEST_TIMEOUT_MS: "12000", FANOUT_BUDGET_MS: "10000" }),
    ConfigError,
  );
  assert.throws(
    () => parseConfig({ FANOUT_BUDGET_MS: "60000" }),
    ConfigError,
  );
  const disabledCache = parseConfig({ CACHE_TTL_MS: "0" });
  assert.equal(disabledCache.cacheTtlMs, 0);
});

test("parseConfig rejects null bytes in DATA_DIR and never creates directory", () => {
  assert.throws(() => parseConfig({ DATA_DIR: "data\0bad" }), ConfigError);

  const tempNonExistent = path.join(
    os.tmpdir(),
    `nuvio-lw-m1-check-${process.pid}-${Date.now()}`,
  );
  const cfg = parseConfig({ DATA_DIR: tempNonExistent });
  assert.equal(cfg.dataDir, path.resolve(tempNonExistent));
  assert.equal(fs.existsSync(tempNonExistent), false);
});

test("parseConfig validates and normalizes IPv4, IPv6, bracketed IPv6, and hostname HOST values", () => {
  const ipv4Loopback = parseConfig({ HOST: "127.0.0.1" });
  assert.equal(ipv4Loopback.host, "127.0.0.1");
  assert.equal(ipv4Loopback.baseUrl, "http://127.0.0.1:3000");
  assert.deepEqual(ipv4Loopback.warnings, []);

  const ipv4NonLoopback = parseConfig({ HOST: "192.168.1.10", PORT: "8080" });
  assert.equal(ipv4NonLoopback.host, "192.168.1.10");
  assert.equal(ipv4NonLoopback.baseUrl, "http://192.168.1.10:8080");
  assert.equal(ipv4NonLoopback.warnings.length, 1);

  const ipv6LoopbackBracketed = parseConfig({ HOST: "[::1]", PORT: "4567" });
  assert.equal(ipv6LoopbackBracketed.host, "::1");
  assert.equal(ipv6LoopbackBracketed.baseUrl, "http://[::1]:4567");
  assert.deepEqual(ipv6LoopbackBracketed.warnings, []);

  const ipv6WildcardBracketed = parseConfig({ HOST: "[::]", PORT: "4567" });
  assert.equal(ipv6WildcardBracketed.host, "::");
  assert.equal(ipv6WildcardBracketed.baseUrl, "http://[::]:4567");
  assert.equal(ipv6WildcardBracketed.warnings.length, 2);

  const ipv6Global = parseConfig({ HOST: "2001:db8::1", PORT: "3000" });
  assert.equal(ipv6Global.host, "2001:db8::1");
  assert.equal(ipv6Global.baseUrl, "http://[2001:db8::1]:3000");
  assert.equal(ipv6Global.warnings.length, 1);

  const upperLocalhost = parseConfig({ HOST: "LOCALHOST" });
  assert.equal(upperLocalhost.host, "LOCALHOST");
  assert.equal(upperLocalhost.baseUrl, "http://LOCALHOST:3000");
  assert.deepEqual(upperLocalhost.warnings, []);

  const hostname = parseConfig({ HOST: "my-node.example.com" });
  assert.equal(hostname.host, "my-node.example.com");
  assert.equal(hostname.baseUrl, "http://my-node.example.com:3000");
  assert.equal(hostname.warnings.length, 1);
});

test("parseConfig rejects malformed HOST syntax without bogus warnings", () => {
  const invalidHosts = [
    "bad:host",
    "127.0.0.1:3000",
    "localhost:3000",
    "http://127.0.0.1",
    "[::1",
    "::1]",
    "[not-ipv6]",
    "[127.0.0.1]",
    "fe80::1%eth0",
    "999.999.999.999",
    "127.0.0.999",
    "1.2.3",
    "foo.123",
    "12345",
    "-bad.local",
    "bad-.local",
    "a..b",
    "host/path",
    "host?x=1",
    "bad host",
    "host\nname",
    `${"a".repeat(64)}.local`,
    `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(20)}`,
  ];

  for (const badHost of invalidHosts) {
    assert.throws(
      () => parseConfig({ HOST: badHost }),
      (err) => {
        assert.ok(err instanceof ConfigError, `expected ConfigError for ${badHost}`);
        assert.ok(
          err.issues.some((i) => i.key === "HOST"),
          `expected HOST issue for ${badHost}`,
        );
        return true;
      },
    );
  }
});
