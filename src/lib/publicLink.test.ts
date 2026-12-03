import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanUrl, publicLink } from "./publicLink";

test("cleanUrl removes campaign, click and recipient parameters but keeps what the shop needs", () => {
  assert.equal(
    cleanUrl("https://shop.example/cigars/serie-v?utm_source=news&utm_medium=email&variant=123&coupon=SAVE10&fbclid=abc&mc_eid=999#top"),
    "https://shop.example/cigars/serie-v?variant=123&coupon=SAVE10",
  );
  assert.equal(cleanUrl("https://shop.example/p?email=me%40example.com&sku=77"), "https://shop.example/p?sku=77");
  assert.equal(cleanUrl("https://shop.example/p?x=someone@example.com&sku=77"), "https://shop.example/p?sku=77", "an email address in any value is dropped");
  assert.equal(cleanUrl("https://shop.example/p?sub=Q29tZXNGcm9tVGhlTmV3c2xldHRlclRyYWNrZXI0NTY3ODkw&sku=1"), "https://shop.example/p?sku=1", "long opaque codes are dropped");
  assert.equal(cleanUrl("https://shop.example/p?uid=42&subscriber_id=7&token=zz&sku=1"), "https://shop.example/p?sku=1");
});

test("cleanUrl removes trk_ style recipient tracking (the shape a retailer's newsletter really uses)", () => {
  const raw = "https://shop.example/especials/1G5E5Y/?trk_msg=GF7U55GR9D2KR8HAM01EN8SM0K&trk_contact=Q8DKOASG5CSNND80Q0GAA6LGOS&trk_sid=B4C2SBSP8GODTT8E79568QU124&trk_link=M9Q446K44JGK37ABCDEFGHIJ12&coupon=SAVE5";
  assert.equal(cleanUrl(raw), "https://shop.example/especials/1G5E5Y/?coupon=SAVE5");
  assert.equal(cleanUrl("https://shop.example/p?code=Q8DKOASG5CSNND80Q0GAA6LGOS&sku=1"), "https://shop.example/p?sku=1", "an unnamed 26-character code is dropped");
  assert.equal(cleanUrl("https://shop.example/p?vitola=robusto&wrapper=maduro&pack=10-count-box"), "https://shop.example/p?vitola=robusto&wrapper=maduro&pack=10-count-box", "ordinary options stay");
  assert.equal(cleanUrl("https://shop.example/p?name=oliva-serie-v-melanio-robusto"), "https://shop.example/p?name=oliva-serie-v-melanio-robusto", "hyphenated words are not a code");
});

test("cleanUrl drops credentials and fragments and refuses anything that isn't a web link", () => {
  assert.equal(cleanUrl("https://user:pw@shop.example/a?b=1#frag"), "https://shop.example/a?b=1");
  assert.equal(cleanUrl("javascript:alert(1)"), null);
  assert.equal(cleanUrl("ftp://shop.example/a"), null);
  assert.equal(cleanUrl("not a url"), null);
  assert.equal(cleanUrl(null), null);
  assert.equal(cleanUrl(""), null);
});

test("publicLink prefers the checked destination and shows the email link only to signed-in people", () => {
  const tracker = "https://click.news.example/ls/click?upn=SUBSCRIBERTOKENSUBSCRIBERTOKENSUBSCRIBERTOKEN";
  const checked = { url: tracker, link_status: "ok", link_final_url: "https://shop.example/serie-v?utm_campaign=x&sku=5" };
  assert.equal(publicLink(checked, false), "https://shop.example/serie-v?sku=5");
  assert.equal(publicLink(checked, true), "https://shop.example/serie-v?sku=5");

  const waiting = { url: tracker, link_status: null, link_final_url: null };
  assert.equal(publicLink(waiting, false), null, "visitors never get the raw email link");
  assert.equal(publicLink({ url: "https://shop.example/a?utm_source=n&q=1", link_status: null, link_final_url: null }, true), "https://shop.example/a?q=1");

  const unreachable = { url: tracker, link_status: "unreachable", link_final_url: "https://elsewhere.example/" };
  assert.equal(publicLink(unreachable, false), null, "an unreachable check says nothing about the destination");
  assert.equal(publicLink({ url: null }, true), null);
});

test("the token inside a visitor's page source can only come from a checked destination", () => {
  const out = publicLink({ url: "https://click.news.example/?u=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef", link_status: "blocked", link_final_url: "https://shop.example/serie-v" }, false);
  assert.equal(out, "https://shop.example/serie-v");
});

test("a check result belongs to the link it was run on: a newer email's link doesn't inherit an older destination", () => {
  const old = "https://click.news.example/?u=OLDLINKOLDLINKOLDLINKOLDLINK";
  const fresh = "https://click.news.example/?u=NEWLINKNEWLINKNEWLINKNEWLINK";
  const checkedOld = { url: old, link_url: old, link_status: "ok", link_final_url: "https://shop.example/sale-one" };
  assert.equal(publicLink(checkedOld, false), "https://shop.example/sale-one");
  const reseen = { ...checkedOld, url: fresh }; // the same deal came again with a new link and hasn't been re-checked
  assert.equal(publicLink(reseen, false), null, "visitors wait for the new link to be checked");
  assert.equal(publicLink(reseen, true), cleanUrl(fresh), "signed-in people get the new email link, not the old destination");
});
