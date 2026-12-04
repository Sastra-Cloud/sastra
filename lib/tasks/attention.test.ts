import { describe, expect, it } from "vitest";

import { previewAttentionTasks, printPaymentFollowUp, selectPersonalWork, splitTasksByAttention } from "./attention";

type Task = { id: string; dueDate: string | null; status: string };

const task = (id: string, dueDate: string | null, status = "todo"): Task => ({
  id,
  dueDate,
  status,
});

it("keeps new direct assignments visible beyond the preview without reordering the queue", () => {
  const tasks = [
    ...Array.from({ length: 6 }, (_, index) => ({ id: `queued-${index}`, assignmentSource: "unknown" })),
    { id: "new-task", assignmentSource: "direct", assignedAt: "2026-11-04T00:01:00Z" },
    { id: "yesterday", assignmentSource: "direct", assignedAt: "2026-11-03T06:59:00Z" },
    { id: "generated", assignmentSource: "system", assignedAt: "2026-11-04T00:01:00Z" },
  ];
  expect(previewAttentionTasks(tasks, "2026-11-03", "America/Los_Angeles").map(task => task.id))
    .toEqual(["queued-0", "queued-1", "queued-2", "queued-3", "queued-4", "new-task"]);
});

describe("splitTasksByAttention", () => {
  it("keeps undated, overdue, and next-30-day tasks in the attention queue", () => {
    const result = splitTasksByAttention(
      [
        task("undated", null),
        task("overdue", "2026-07-01"),
        task("boundary", "2026-08-09"),
        task("future", "2026-08-10"),
      ],
      "2026-07-10"
    );

    expect(result.attention.map((item) => item.id)).toEqual([
      "undated",
      "overdue",
      "boundary",
    ]);
    expect(result.later.map((item) => item.id)).toEqual(["future"]);
  });

  it("keeps started and review work visible even with a far-future due date", () => {
    const result = splitTasksByAttention(
      [
        task("started", "2027-01-31", "in_progress"),
        task("review", "2027-01-31", "review"),
        task("todo", "2027-01-31"),
      ],
      "2026-07-10"
    );

    expect(result.attention.map((item) => item.id)).toEqual(["started", "review"]);
    expect(result.later.map((item) => item.id)).toEqual(["todo"]);
  });
});

it("uses the same started-first queue without disturbing manual order", () => {
  const rows = [task("manual-first", null), task("working", "2027-01-01", "in_progress"), task("overdue", "2025-01-01"), task("later", "2027-01-01"), task("review", null, "review"), task("done", null, "done")];
  const selected = selectPersonalWork(rows, "2026-07-10");
  expect(selected.ordered.map(t => t.id)).toEqual(["working", "review", "manual-first", "overdue"]);
  expect(selected.later.map(t => t.id)).toEqual(["later"]);
});

it("keeps every task due today ahead of a large overdue and started backlog", () => {
  const rows = [
    ...Array.from({ length: 12 }, (_, index) => task(`overdue-${index}`, "2026-07-01")),
    task("other-started", null, "in_progress"),
    task("today-review", "2026-07-10", "review"),
    task("today-todo", "2026-07-10"),
    task("today-started", "2026-07-10", "in_progress"),
    ...Array.from({ length: 5 }, (_, index) => task(`today-${index}`, "2026-07-10")),
    task("today-done", "2026-07-10", "done"),
  ];
  const selected = selectPersonalWork(rows, "2026-07-10");
  const todayIds = ["today-review", "today-todo", "today-started", ...Array.from({ length: 5 }, (_, index) => `today-${index}`)];
  expect(selected.dueToday.map(t => t.id)).toEqual(todayIds);
  expect(selected.ordered.slice(0, todayIds.length).map(t => t.id)).toEqual(todayIds);
  expect(selected.working.map(t => t.id)).toEqual(["other-started"]);
  expect(selected.attention.map(t => t.id)).toEqual(rows.slice(0, 12).map(t => t.id));
  expect(new Set(selected.ordered).size).toBe(selected.ordered.length);
});

it("regroups completion and due-date edits and restores the original groups on rollback", () => {
  const rows = [task("old", "2026-07-01"), task("today", "2026-07-10")];
  expect(selectPersonalWork(rows, "2026-07-10").dueToday.map(t => t.id)).toEqual(["today"]);
  const completed = rows.map(t => t.id === "today" ? { ...t, status: "done" } : t);
  expect(selectPersonalWork(completed, "2026-07-10").dueToday).toEqual([]);
  const rescheduled = rows.map(t => t.id === "old" ? { ...t, dueDate: "2026-07-10" } : t);
  expect(selectPersonalWork(rescheduled, "2026-07-10").dueToday.map(t => t.id)).toEqual(["old", "today"]);
  expect(selectPersonalWork(rescheduled, "2026-07-10").attention).toEqual([]);
  expect(selectPersonalWork(rows, "2026-07-10").attention.map(t => t.id)).toEqual(["old"]);
});

it("groups payment follow-ups by their effective date in the workspace timezone", () => {
  const payment = { ...task("payment", "2026-10-10", "review"), printPaymentStatus: "requested", printWireRequestedAt: "2026-10-02T00:30:00Z" };
  // The request was Thursday in Los Angeles but Friday in UTC.
  expect(selectPersonalWork([payment], "2026-10-06", "America/Los_Angeles").dueToday).toEqual([payment]);
  expect(selectPersonalWork([payment], "2026-10-06", "UTC").waiting).toEqual([payment]);
  const todayDeadline = { ...payment, dueDate: "2026-10-06" };
  expect(selectPersonalWork([todayDeadline], "2026-10-06", "UTC").dueToday).toEqual([todayDeadline]);
  expect(selectPersonalWork([payment], "2026-10-07", "America/Los_Angeles").attention).toEqual([payment]);
});

it("waits three business days after a wire request and then returns the task to attention", () => {
  const payment = { ...task("payment", null, "review"), printPaymentStatus: "requested", printWireRequestedAt: new Date("2026-09-25T20:00:00Z") };
  expect(printPaymentFollowUp(payment, "2026-09-29", "America/Los_Angeles")).toEqual({ state: "waiting", date: "2026-09-30" });
  expect(selectPersonalWork([payment], "2026-09-29", "America/Los_Angeles").waiting.map(t => t.id)).toEqual(["payment"]);
  expect(selectPersonalWork([payment], "2026-09-30", "America/Los_Angeles").ordered.map(t => t.id)).toEqual(["payment"]);
  const sent = { ...payment, printPaymentStatus: "sent" };
  expect(selectPersonalWork([sent], "2026-09-29", "America/Los_Angeles").waiting).toEqual([sent]);
  expect(selectPersonalWork([sent], "2026-09-30", "America/Los_Angeles").ordered).toEqual([sent]);
});

it("uses an earlier payment due date and treats an unknown send time as due", () => {
  const payment = { ...task("payment", null, "review"), printPaymentStatus: "requested", printWireRequestedAt: new Date("2026-09-25T20:00:00Z"), printPaymentDueDate: "2026-09-28" };
  expect(printPaymentFollowUp(payment, "2026-09-27", "America/Los_Angeles")).toEqual({ state: "waiting", date: "2026-09-28" });
  expect(printPaymentFollowUp({ ...payment, printWireRequestedAt: null }, "2026-09-27")).toEqual({ state: "due", date: "2026-09-27" });
});

describe("requests from teammates", () => {
  const request = (id: string, fields = {}) => ({
    ...task(id, null), assignedTo: "me", assignedBy: "teammate",
    assignmentSource: "direct", assignedAt: "2026-07-10T10:00:00Z",
    assignmentDeferredAt: null as Date | null, priority: "medium", ...fields,
  });

  it("reserves intentional teammate requests outside a long backlog, including older and assistant-approved requests", () => {
    const result = selectPersonalWork([
      ...Array.from({ length: 25 }, (_, index) => task(`overdue-${index}`, "2026-07-01")),
      request("old-request", { assignedAt: "2025-01-01T00:00:00Z" }),
      request("approved-assistant-request"),
      request("urgent", { priority: "urgent" }),
      request("own-assistant-request", { assignedBy: "me" }),
      request("automatic", { assignmentSource: "system" }),
      request("unknown-history", { assignmentSource: "unknown" }),
      request("payment", { printPaymentId: "payment" }),
      request("managed", { lectioManaged: true }),
    ], "2026-07-10");
    expect(result.fromTeammates.map(row => row.id)).toEqual(["urgent", "approved-assistant-request", "old-request"]);
    expect(result.attention).toHaveLength(30);
    expect(result.ordered.slice(0, 3)).toEqual(result.fromTeammates);
    expect(new Set(result.ordered.map(row => row.id)).size).toBe(result.ordered.length);
  });

  it("keeps shared order and lifecycle changes authoritative and restores a failed Later choice", () => {
    const original = request("request");
    const selected = selectPersonalWork([request("selected", { isNextUp: true }), original], "2026-07-10");
    expect(selected.nextUp.map(row => row.id)).toEqual(["selected"]);
    expect(selected.fromTeammates).toEqual([original]);
    const deferred = selectPersonalWork([{ ...original, assignmentDeferredAt: new Date() }], "2026-07-10");
    expect(deferred.fromTeammates).toEqual([]);
    expect(deferred.later.map(row => row.id)).toEqual(["request"]);
    expect(selectPersonalWork([original], "2026-07-10").fromTeammates).toEqual([original]);
    const changed = selectPersonalWork([
      request("started", { status: "in_progress" }),
      request("dated", { dueDate: "2026-07-10" }),
      request("done", { status: "done" }),
      request("manager-selected", { isNextUp: true, assignmentDeferredAt: new Date() }),
    ], "2026-07-10");
    expect(changed.fromTeammates).toEqual([]);
    expect(changed.working.map(row => row.id)).toEqual(["started"]);
    expect(changed.dueToday.map(row => row.id)).toEqual(["dated"]);
    expect(changed.nextUp.map(row => row.id)).toEqual(["manager-selected"]);
    expect(changed.later).toEqual([]);
  });
});

describe("Shared Next up", () => {
  it("keeps manager order ahead of dated and started work, including far-future selections", () => {
    const first = { ...task("undated", null), isNextUp: true, rank: 1 };
    const second = { ...task("future", "2027-01-01"), isNextUp: true, rank: 2 };
    const result = selectPersonalWork([
      task("today", "2026-07-10"), second, task("started", null, "in_progress"), first,
      ...Array.from({ length: 15 }, (_, index) => task(`dated-${index}`, "2026-07-01")),
    ], "2026-07-10");
    expect(result.nextUp.map(row => row.id)).toEqual(["undated", "future"]);
    expect(result.ordered.slice(0, 3).map(row => row.id)).toEqual(["undated", "future", "today"]);
    expect(result.later).toEqual([]);
    expect(new Set(result.ordered.map(row => row.id)).size).toBe(result.ordered.length);
  });
  it("keeps all today's deadlines represented once when one is selected", () => {
    const selected = { ...task("next-today", "2026-07-10"), isNextUp: true };
    const result = selectPersonalWork([selected, task("today", "2026-07-10")], "2026-07-10");
    expect(result.dueToday.map(row => row.id)).toEqual(["next-today", "today"]);
    expect(result.remainingDueToday.map(row => row.id)).toEqual(["today"]);
    expect(result.ordered.map(row => row.id)).toEqual(["next-today", "today"]);
  });
  it("skips a blocked first choice and retains payment confirmation timing", () => {
    const blocked = { ...task("blocked", null), isNextUp: true, blockedByTitle: "Predecessor" };
    const waiting = { ...task("waiting", null, "review"), isNextUp: true, printPaymentStatus: "requested", printWireRequestedAt: "2026-07-10T12:00:00Z" };
    const ready = { ...task("ready", null), isNextUp: true };
    const result = selectPersonalWork([blocked, waiting, ready], "2026-07-10");
    expect(result.nextUp).toEqual([ready]);
    expect(result.blockedNextUp).toEqual([blocked]);
    expect(result.waiting).toEqual([waiting]);
    expect(result.attention).toEqual([]);
  });
  it("caps only the preview and restores the exact selection after a failed completion", () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({ ...task(`next-${index}`, null), isNextUp: true, rank: index }));
    expect(selectPersonalWork(rows, "2026-07-10", "UTC", 3).nextUp.map(row => row.id)).toEqual(["next-0", "next-1", "next-2"]);
    expect(selectPersonalWork(rows, "2026-07-10", "UTC", 3).nextUpCount).toBe(5);
    const completed = rows.map(row => row.id === "next-0" ? { ...row, status: "done", isNextUp: false } : row);
    expect(selectPersonalWork(completed, "2026-07-10", "UTC", 3).nextUp[0].id).toBe("next-1");
    expect(selectPersonalWork(rows, "2026-07-10", "UTC", 3).nextUp[0].id).toBe("next-0");
  });
});
