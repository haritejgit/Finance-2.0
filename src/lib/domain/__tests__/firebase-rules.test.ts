import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("firestore.rules enforces deny-by-default and owner isolation", () => {
  const rules = readFileSync(resolve(process.cwd(), "firestore.rules"), "utf8");
  assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rules, /function isOwnerUser\(ownerId\)/);
  assert.match(rules, /function isActiveNestedOf\(ownerId\)/);
  assert.match(rules, /function ownerImmutableOnUpdate\(\)/);
  assert.match(rules, /match \/profiles\/\{uid\}/);
  assert.match(rules, /match \/blockedIdentities\/\{docId\}/);
  assert.match(rules, /match \/nestedAccounts\/\{nestedUid\}/);
});

test("firebase.json configures static hosting out/ with query route rewrites", () => {
  const cfg = JSON.parse(readFileSync(resolve(process.cwd(), "firebase.json"), "utf8"));
  assert.equal(cfg.hosting.public, "out");
  assert.equal(cfg.hosting.cleanUrls, true);
  assert.ok(Array.isArray(cfg.hosting.rewrites));
  const destinations = cfg.hosting.rewrites.map((r: { destination: string }) => r.destination);
  assert.ok(destinations.includes("/villages.html"));
  assert.ok(destinations.includes("/customers.html"));
});

test("next.config.ts is configured for static export", () => {
  const cfg = readFileSync(resolve(process.cwd(), "next.config.ts"), "utf8");
  assert.match(cfg, /output:\s*["']export["']/);
  assert.match(cfg, /unoptimized:\s*true/);
});
