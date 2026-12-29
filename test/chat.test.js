"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { app } = require("../index");

test("POST /chat validates requests before accessing Firestore", async (t) => {
  const { DocumentReference } = require("@google-cloud/firestore");
  const get = t.mock.method(DocumentReference.prototype, "get", async () => ({ exists: false }));
  const set = t.mock.method(DocumentReference.prototype, "set", async () => {});
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/chat";

  for (const [body, error] of [
    [{ sessionId: "test", message: " " }, "Missing message"],
    [{ message: "Hallo" }, "Missing sessionId"],
  ]) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
  }
  assert.equal(get.mock.callCount(), 0);
  assert.equal(set.mock.callCount(), 0);

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Ik wil onderhoud", sessionId: "test" }),
  });
  assert.equal(response.status, 200);
  assert.ok((await response.json()).reply?.trim());
  assert.equal(set.mock.callCount(), 1);
});

test("POST /chat hands off only when required answers are still missing at the limit", async (t) => {
  const { DocumentReference } = require("@google-cloud/firestore");
  const previous = process.env.MAX_FOLLOWUPS_PER_INTENT;
  process.env.MAX_FOLLOWUPS_PER_INTENT = "6";
  t.after(() => {
    if (previous === undefined) delete process.env.MAX_FOLLOWUPS_PER_INTENT;
    else process.env.MAX_FOLLOWUPS_PER_INTENT = previous;
  });
  const answered = {
    vehicle_brand_model: "Volvo 960", vehicle_engine: "3.0", vehicle_year: "1996",
    vehicle_km: "180000", oh_type: "groot", oh_last_service: "2025", oh_interval: "jaarlijks",
  };
  t.mock.method(DocumentReference.prototype, "get", async () => ({
    exists: true,
    data: () => ({
      state: {
        intent: "onderhoud", intentLocked: true, category: "personenauto",
        ctx: { askedCount: { onderhoud: 6 }, answered: { ...answered } },
      },
    }),
  }));
  t.mock.method(DocumentReference.prototype, "set", async () => {});
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  async function send() {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Ik wil onderhoud", sessionId: "limit" }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  const incomplete = await send();
  assert.deepEqual(incomplete.missing, ["contact_when"]);
  assert.match(incomplete.reply, /Nog nodig: contact_when/);
  assert.equal(incomplete.noFollowup, true);

  answered.contact_when = "maandag";
  const complete = await send();
  assert.deepEqual(complete.missing, []);
  assert.doesNotMatch(complete.reply, /Nog nodig:/);
});
