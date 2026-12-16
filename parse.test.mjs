import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseVehicles, parsePredictions, FeedError, modeOf, arr } from "../src/parse.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

test("vehicles: real response parses to domain objects with seconds since report", () => {
  const { lastTime, vehicles } = parseVehicles(fixture("vehicles.json"));
  assert.equal(typeof lastTime, "number");
  assert.equal(vehicles.length, 6);
  const car = vehicles.find((v) => v.id === "4507");
  assert.deepEqual(Object.keys(car).sort(), ["dir", "heading", "id", "kmh", "lat", "lon", "mode", "route", "secs"]);
  assert.equal(car.mode, "streetcar");
  assert.equal(car.secs, 7);
});

test("vehicles: a single vehicle sent as an object (not an array) still parses", () => {
  const body = { lastTime: { time: "1000" }, vehicle: { id: "8801", routeTag: "29", lat: "43.7", lon: "-79.4", secsSinceReport: "4", predictable: "true" } };
  assert.equal(parseVehicles(body).vehicles.length, 1);
});

test("vehicles: not-in-service and broken entries are dropped; nothing left is a failure", () => {
  const body = {
    lastTime: { time: "1000" },
    vehicle: [
      { id: "1", routeTag: "29", lat: "43.7", lon: "-79.4", secsSinceReport: "4", predictable: "false" },
      { id: "2", lat: "43.7", lon: "-79.4", secsSinceReport: "4", predictable: "true" },
      { id: "3", routeTag: "29", lat: "x", lon: "-79.4", secsSinceReport: "4", predictable: "true" },
    ],
  };
  assert.throws(() => parseVehicles(body), (e) => e instanceof FeedError && e.kind === "empty");
});

test("vehicles: HTTP-200 refusal, missing lastTime and empty fleet are typed failures", () => {
  assert.throws(() => parseVehicles({ Error: { content: "too many", shouldRetry: "false" } }), { kind: "refused" });
  assert.throws(() => parseVehicles({ vehicle: [] }), { kind: "malformed" });
  assert.throws(() => parseVehicles({ lastTime: { time: "5" } }), { kind: "empty" });
});

test("mode: the fleet decides, not the route number", () => {
  assert.equal(modeOf("4400"), "streetcar");
  assert.equal(modeOf("4699"), "streetcar");
  assert.equal(modeOf("4439"), "streetcar"); // ran night route 305 on 2026-12-16
  assert.equal(modeOf("4399"), "bus");
  assert.equal(modeOf("4700"), "bus");
  assert.equal(modeOf("8589"), "bus"); // a bus on 504 King
});

test("predictions: real response with a no-service route and a layover", () => {
  const groups = parsePredictions(fixture("predictions.json"));
  const night = groups.find((g) => g.route === "304");
  const king = groups.find((g) => g.route === "504");
  assert.equal(night.noService, true);
  assert.equal(king.noService, false);
  assert.ok(king.predictions.some((p) => p.layover));
  assert.ok(king.predictions.every((p) => typeof p.seconds === "number"));
  assert.match(king.predictions[0].dirTitle, /towards/);
});

test("predictions: refusal and missing body are failures", () => {
  assert.throws(() => parsePredictions({ Error: "bad stop" }), { kind: "refused" });
  assert.throws(() => parsePredictions({}), { kind: "malformed" });
});

test("arr normalises singular fields", () => {
  assert.deepEqual(arr(undefined), []);
  assert.deepEqual(arr({ a: 1 }), [{ a: 1 }]);
  assert.deepEqual(arr([1, 2]), [1, 2]);
});
