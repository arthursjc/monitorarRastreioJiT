import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { configuredTrackings } from "../src/index.js";
import { extractImileEvents, isImileDelivered, md5Hex, rsaEncryptBase64 } from "../src/imile.js";

test("md5Hex confere com node:crypto", () => {
  for (const text of ["", "a", "3320149454620imileTrackQuery2024", "x".repeat(200)]) {
    assert.equal(md5Hex(text), createHash("md5").update(text).digest("hex"));
  }
});

test("rsaEncryptBase64 gera bloco PKCS#1 v1.5 de 256 bytes de 256 bytes e aleatorio", () => {
  const mine = Buffer.from(rsaEncryptBase64("3320149454620"), "base64");
  assert.equal(mine.length, 256);
  assert.notEqual(rsaEncryptBase64("3320149454620"), rsaEncryptBase64("3320149454620"));
});

test("extractImileEvents le trackInfos, remove o 【centro】 e mantem o mais novo primeiro", () => {
  const events = extractImileEvents({
    resultObject: { trackInfos: [
      { content: "【Drop JDR】Your order has been received.", trackStageTx: "Received", time: "2026-11-27 15:47:42" },
      { content: "Order submitted, pending to receive.", trackStageTx: "Order Creation", time: "2026-11-21 23:42:25" },
    ] },
  });
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { time: "2026-11-27 15:47:42", status: "Received", desc: "Your order has been received.", deliveryName: "" });
  assert.deepEqual(extractImileEvents({ resultObject: null }), []);
});

test("isImileDelivered nao confunde Undelivered com entregue", () => {
  assert.equal(isImileDelivered({ status: "Delivered", desc: "" }), true);
  assert.equal(isImileDelivered({ status: "Undelivered", desc: "" }), false);
  assert.equal(isImileDelivered({ status: "Received", desc: "Your order has been received." }), false);
});

test("IMILE_CODES entra na lista de rastreios", () => {
  const result = configuredTrackings({ IMILE_CODES: "3320149454620", IMILE_LABELS: "3320149454620=Pedido" });
  assert.deepEqual(result, [{ carrier: "imile", code: "3320149454620", label: "Pedido" }]);
});
