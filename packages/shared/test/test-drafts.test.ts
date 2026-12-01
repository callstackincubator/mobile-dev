import test from "node:test";
import assert from "node:assert/strict";
import { recordedStepSchema } from "../src/test-drafts.ts";
import type { RecordedStep } from "../src/test-recording.ts";

// A draft is how a recording survives the panel being rebuilt, so every step an Apple TV recording
// produces has to round-trip through it, or a tvOS recording is lost on the first reload.
test("a kept recording accepts the Apple TV steps", () => {
  const selector = { kind: "testId", testId: "play" } as const;
  const steps: RecordedStep[] = [
    { id: "a", kind: "press", button: "select", label: "Press select" },
    { id: "b", kind: "press", button: "select", durationMs: 800, label: "Hold select" },
    { id: "c", kind: "pressUntilFocused", selector, direction: "down", maxPresses: 20, label: "Press down until focused" },
    { id: "d", kind: "assertFocused", selector, label: "Expect focused" },
  ];
  for (const step of steps) assert.deepEqual(recordedStepSchema.parse(step), step);
});

test("a kept recording still refuses a remote button or press bound that does not exist", () => {
  assert.equal(recordedStepSchema.safeParse({ id: "a", kind: "press", button: "playPause", label: "x" }).success, false);
  assert.equal(recordedStepSchema.safeParse({ id: "a", kind: "press", button: "up", durationMs: 99_999, label: "x" }).success, false);
  assert.equal(recordedStepSchema.safeParse({ id: "a", kind: "pressUntilFocused", selector: { kind: "testId", testId: "p" }, maxPresses: 0, label: "x" }).success, false);
});
