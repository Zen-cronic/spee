// Review round 2, finding 4: a body that is not JSON gets the same fixed 400 answer on the plugin
// routes as on the hub's own. A demo hub with synthetic data; pushes stay off.
import { afterEach, describe, expect, it } from "vitest";
import { closeAllHubs, startHub } from "./watch-helpers.js";

afterEach(async () => {
  await closeAllHubs();
});

describe("review 2: malformed JSON on plugin routes", () => {
  it("POST /api/live/mode and POST /api/sessions/<id>/setting with a lone brace answer 400 bad_request", async () => {
    const hub = await startHub();
    for (const path of ["/api/live/mode", "/api/sessions/any/setting", "/api/devices"]) {
      const r = await hub.call("POST", path, "{");
      expect(r.status, path).toBe(400);
      expect(r.body, path).toEqual({ error: "bad_request", message: "the body is not valid JSON" });
    }
    // A real plugin route still works afterwards.
    expect((await hub.call("POST", "/api/live/mode", { enabled: false })).status).toBe(200);
  });
});
