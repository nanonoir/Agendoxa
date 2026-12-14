import assert from "node:assert/strict";
import { test } from "node:test";
import {
  serializeTakeoverMinutes,
  takeoverDurationOptions,
} from "../src/app/crm/[tenantId]/inbox/takeover-duration.mjs";

test("takeover duration options serialize to the original native select values", () => {
  assert.deepEqual(
    takeoverDurationOptions.map(({ value, label }) => [
      label,
      serializeTakeoverMinutes(value),
    ]),
    [
      ["Hasta que la devuelva", ""],
      ["15 minutos", "15"],
      ["30 minutos", "30"],
      ["60 minutos", "60"],
    ],
  );
});
