import { test } from "node:test";
import assert from "node:assert/strict";
import { vitolaGroup, wrapperGroup } from "./attributes";

test("vitola names are canonicalized, most specific first", () => {
  assert.equal(vitolaGroup(null, "Oliva Serie V Double Robusto Box of 24"), "Double Robusto");
  assert.equal(vitolaGroup("robusto", "Anything"), "Robusto");
  assert.equal(vitolaGroup("Short Robusto", "x"), "Short Robusto");
  assert.equal(vitolaGroup(null, "Padron 1964 Anniversary Exclusivo 5-pack"), null, "no size name printed: no guess");
  assert.equal(vitolaGroup("5x54", "Foo Toro"), "Toro", "falls back to the title when the field is only dimensions");
  assert.equal(vitolaGroup(null, "Jas Sum Kral Nica Uber-Bouty Darlings"), null);
  assert.equal(vitolaGroup(null, "Perdomo Petite Corona"), "Petit Corona");
  assert.equal(vitolaGroup(null, "Rocky Patel Toro Gordo"), "Gordo");
});

test("wrapper names are canonicalized; weak words only count from the wrapper field", () => {
  assert.equal(wrapperGroup(null, "Arturo Fuente 8-5-8 Sun Grown Maduro Robusto"), "Maduro");
  assert.equal(wrapperGroup("Connecticut Shade", "x"), "Connecticut");
  assert.equal(wrapperGroup("natural", "x"), "Natural");
  assert.equal(wrapperGroup("shade", "x"), "Connecticut");
  assert.equal(wrapperGroup(null, "All natural savings event"), null, "'natural' in a title is not a wrapper");
  assert.equal(wrapperGroup(null, "Oliva Serie V Double Robusto"), null);
});
