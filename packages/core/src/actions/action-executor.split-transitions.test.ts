import { describe, it, expect, beforeEach } from "vitest";
import { ActionExecutor } from "./action-executor";
import type { Project, Clip, Track, Transition, Action } from "../types";

const SETTINGS = {
  width: 1920,
  height: 1080,
  frameRate: 30,
  sampleRate: 48000,
  channels: 2,
} as const;

const makeClip = (
  id: string,
  startTime: number,
  duration: number,
  overrides: Partial<Clip> = {},
): Clip => ({
  id,
  mediaId: "media-1",
  trackId: "track-1",
  startTime,
  duration,
  inPoint: 0,
  outPoint: duration,
  effects: [],
  audioEffects: [],
  transform: {
    position: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
    anchor: { x: 0.5, y: 0.5 },
    opacity: 1,
  },
  volume: 1,
  keyframes: [],
  ...overrides,
});

const makeTransition = (
  id: string,
  clipAId: string,
  clipBId: string,
): Transition => ({
  id,
  clipAId,
  clipBId,
  type: "crossfade",
  duration: 1,
  params: { curve: "ease" },
});

const makeProject = (clips: Clip[], transitions: Transition[]): Project => {
  const track: Track = {
    id: "track-1",
    type: "video",
    name: "Video 1",
    clips,
    transitions,
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
  };
  return {
    id: "project-1",
    name: "Test Project",
    createdAt: 0,
    modifiedAt: 0,
    settings: SETTINGS,
    mediaLibrary: { items: [] },
    timeline: {
      tracks: [track],
      subtitles: [],
      duration: 0,
      markers: [],
    },
  };
};

const splitAction = (clipId: string, time: number): Action =>
  ({
    id: `split-${clipId}-${time}`,
    type: "clip/split",
    params: { clipId, time },
  }) as unknown as Action;

const getTrack = (project: Project) => project.timeline.tracks[0];

describe("clip/split transition migration (issue: split breaks adjacent transitions)", () => {
  let executor: ActionExecutor;

  beforeEach(() => {
    executor = new ActionExecutor();
  });

  it("reassigns an outgoing transition to the second half after splitting the from-clip", async () => {
    // X (0-10) -> C (10-15) with a transition from X to C.
    const project = makeProject(
      [makeClip("X", 0, 10), makeClip("C", 10, 5)],
      [makeTransition("tr-1", "X", "C")],
    );

    const result = await executor.execute(splitAction("X", 5), project);
    expect(result.success).toBe(true);

    const track = getTrack(project);
    // X split into X (0-5) + a new second half (5-10).
    const secondHalf = track.clips.find(
      (c) => c.id !== "X" && c.id !== "C" && c.startTime === 5,
    );
    expect(secondHalf).toBeDefined();

    // The transition must now start from the second half (adjacent to C),
    // not from the first half which sits mid-timeline.
    expect(track.transitions).toHaveLength(1);
    expect(track.transitions[0].clipAId).toBe(secondHalf!.id);
    expect(track.transitions[0].clipBId).toBe("C");
  });

  it("keeps an incoming transition pointing at the first half after splitting the to-clip", async () => {
    // A (0-5) -> X (5-15) with a transition from A to X.
    const project = makeProject(
      [makeClip("A", 0, 5), makeClip("X", 5, 10)],
      [makeTransition("tr-1", "A", "X")],
    );

    const result = await executor.execute(splitAction("X", 10), project);
    expect(result.success).toBe(true);

    const track = getTrack(project);
    // X keeps its id as the first half (5-10), so the incoming transition
    // stays valid without any remap.
    expect(track.transitions).toHaveLength(1);
    expect(track.transitions[0].clipAId).toBe("A");
    expect(track.transitions[0].clipBId).toBe("X");
  });

  it("restores the original transition wiring when the split is undone", async () => {
    const project = makeProject(
      [makeClip("X", 0, 10), makeClip("C", 10, 5)],
      [makeTransition("tr-1", "X", "C")],
    );

    await executor.execute(splitAction("X", 5), project);
    const undo = await executor.undo(project);
    expect(undo.success).toBe(true);

    const track = getTrack(project);
    // Merge collapses the two halves back into the original clip and the
    // transition points at the original id again — no orphaned reference.
    expect(track.clips.some((c) => c.id === "X")).toBe(true);
    expect(track.transitions).toHaveLength(1);
    expect(track.transitions[0].clipAId).toBe("X");
    expect(track.transitions[0].clipBId).toBe("C");
  });
});
