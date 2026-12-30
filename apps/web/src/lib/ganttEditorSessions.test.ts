import assert from "node:assert/strict";
import test from "node:test";

import {
  closeParkedConfirmMessage,
  collapsedUnsavedLabel,
  eventEditorSessionKey,
  findParkedByEventId,
  findParkedNewSession,
  localEditorSessionKey,
  markParkedRemoteHint,
  parkEditorSession,
  parkedDirtyEventIds,
  parkedEventIds,
  parkedHasUnsaved,
  sandboxSwitchConfirmMessage,
  takeParkedSession,
  unsavedEditorCount
} from "./ganttEditorSessions.ts";

type Session = {
  key: string;
  eventId: string | null;
  copyFromTitle: string | null;
  unsavedCount: number;
  remoteHint: boolean;
  title: string;
};

function session(patch: Partial<Session> & Pick<Session, "key">): Session {
  return {
    eventId: patch.eventId ?? (patch.key.startsWith("event:") ? patch.key.slice(6) : null),
    copyFromTitle: null,
    unsavedCount: 0,
    remoteHint: false,
    title: patch.key,
    ...patch
  };
}

test("park replaces a session with the same key and keeps others", () => {
  const first = session({ key: eventEditorSessionKey("e1"), unsavedCount: 2, title: "A" });
  const second = session({ key: eventEditorSessionKey("e2"), unsavedCount: 1, title: "B" });
  const parked = parkEditorSession(parkEditorSession([], first), second);
  const updated = parkEditorSession(parked, { ...first, unsavedCount: 4, title: "A2" });
  assert.equal(updated.length, 2);
  assert.equal(updated.find((item) => item.key === first.key)?.unsavedCount, 4);
  assert.equal(updated.find((item) => item.key === first.key)?.title, "A2");
  assert.equal(findParkedByEventId(updated, "e2")?.title, "B");
});

test("take restores one session and leaves the rest parked", () => {
  const parked = [
    session({ key: eventEditorSessionKey("e1"), title: "A" }),
    session({ key: eventEditorSessionKey("e2"), title: "B" }),
    session({ key: localEditorSessionKey("new", 1), eventId: null, title: "N" })
  ];
  const taken = takeParkedSession(parked, eventEditorSessionKey("e2"));
  assert.equal(taken.session?.title, "B");
  assert.deepEqual(
    taken.parked.map((item) => item.title),
    ["A", "N"]
  );
  assert.equal(takeParkedSession(parked, "missing").session, null);
});

test("new draft is found without an event id and dirty ids skip clean cards", () => {
  const parked = [
    session({ key: eventEditorSessionKey("e1"), unsavedCount: 3 }),
    session({ key: eventEditorSessionKey("e2"), unsavedCount: 0 }),
    session({ key: localEditorSessionKey("new", 2), eventId: null, unsavedCount: 1 }),
    session({ key: localEditorSessionKey("copy", 3), eventId: null, copyFromTitle: "ТО", unsavedCount: 2 })
  ];
  assert.equal(findParkedNewSession(parked)?.key, localEditorSessionKey("new", 2));
  assert.deepEqual(parkedEventIds(parked), ["e1", "e2"]);
  assert.deepEqual(parkedDirtyEventIds(parked), ["e1"]);
  assert.equal(parkedHasUnsaved(parked), true);
  assert.equal(parkedHasUnsaved([session({ key: "event:e2", unsavedCount: 0 })]), false);
});

test("unsaved count includes labor and tows only for an existing event", () => {
  assert.equal(
    unsavedEditorCount({ eventDiffCount: 2, laborDirty: true, towDirty: true, hasEventId: true }),
    4
  );
  assert.equal(
    unsavedEditorCount({ eventDiffCount: 2, laborDirty: true, towDirty: true, hasEventId: false }),
    3
  );
  assert.equal(collapsedUnsavedLabel(3), "Не сохранено: 3");
  assert.match(closeParkedConfirmMessage("C-check · 73701", 2), /Несохранённых изменений: 2/);
  assert.match(sandboxSwitchConfirmMessage(2), /несохранённые карточки: 2/);
});

test("remote hint marks only the touched parked event", () => {
  const parked = [
    session({ key: eventEditorSessionKey("e1"), remoteHint: false }),
    session({ key: eventEditorSessionKey("e2"), remoteHint: false })
  ];
  const next = markParkedRemoteHint(parked, "e2");
  assert.equal(next[0]?.remoteHint, false);
  assert.equal(next[1]?.remoteHint, true);
  assert.equal(markParkedRemoteHint(next, "e2"), next);
});
