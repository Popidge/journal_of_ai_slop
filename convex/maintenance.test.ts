/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.ts");
const submission = {
  title: "A study of coffee rings",
  authors: "GPT and a human",
  content: "A short manuscript.",
  tags: ["Nonsense"],
  confirmTerms: true as const,
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("submission and public visibility", () => {
  it("fills public lists with visible papers before applying the limit", async () => {
    const t = convexTest(schema, modules);
    const [accepted, rejected] = await t.run(async ctx => {
      const paper = {
        title: submission.title, authors: submission.authors, content: submission.content,
        tags: submission.tags, submittedAt: 1,
      };
      const accepted = await ctx.db.insert("papers", { ...paper, status: "accepted" });
      const rejected = await ctx.db.insert("papers", { ...paper, status: "rejected" });
      await ctx.db.insert("papers", { ...paper, status: "pending" });
      await ctx.db.insert("papers", { ...paper, status: "under_review" });
      for (const status of ["accepted", "rejected"] as const) {
        await ctx.db.insert("papers", {
          ...paper, status, moderation: { blocked: true, overallSeverity: 1, categories: [], reason: "fixture", blockedAt: 2 },
        });
      }
      return [accepted, rejected];
    });
    const list = async (status?: Doc<"papers">["status"], limit = 1) => {
      const results: Doc<"papers">[] = await t.query(api.papers.listPapers, { status, limit });
      return results.map(paper => paper._id);
    };
    expect(await list()).toEqual([rejected]);
    expect(await list(undefined, 2)).toEqual([rejected, accepted]);
    expect(await list("accepted")).toEqual([accepted]);
    expect(await list("rejected")).toEqual([rejected]);
    expect(await list("pending")).toEqual([]);
    expect(await list("under_review")).toEqual([]);
  });

  it("enforces the same rules on both submission entry points", async () => {
    const t = convexTest(schema, modules);
    const invalidInputs = [
      { ...submission, authors: "Only a human" },
      { ...submission, content: "a".repeat(19001) },
      { ...submission, tags: ["Unknown"] },
      { ...submission, notificationEmail: "invalid" },
    ];
    for (const input of invalidInputs) {
      await expect(t.mutation(api.papers.submitPaper, input)).rejects.toThrow();
      const response = await t.fetch("/api/papers", {
        method: "POST",
        body: JSON.stringify(input),
      });
      expect(response.status).toBe(400);
    }
    for (const input of [null, { ...submission, title: 42 }, { ...submission, confirmTerms: false }]) {
      const response = await t.fetch("/api/papers", {
        method: "POST", body: JSON.stringify(input),
      });
      expect(response.status).toBe(400);
    }
    const response = await t.fetch("/api/papers", {
      method: "POST", body: JSON.stringify(submission),
    });
    expect(response.status).toBe(201);
    const id = await t.mutation(api.papers.submitPaper, submission);
    expect(await t.query(api.papers.getPaper, { id })).toBeNull();
    expect(await t.query(api.papers.listPapers, {})).toEqual([]);
    await t.mutation(internal.papers.updatePaperStatus, { paperId: id, status: "accepted" });
    expect(await t.query(api.papers.getPaper, { id })).toMatchObject({ title: submission.title });
  });
});

describe("durable publication", () => {
  it("keeps all five independent votes and the existing acceptance threshold", async () => {
    vi.stubEnv("PIPELINE_SMOKE_TEST_MODE", "true");
    vi.stubEnv("CONVEX_DEPLOYMENT", "dev:maintenance-test");
    vi.stubGlobal("fetch", () => {
      throw new Error("Unexpected external request during review fixture");
    });
    const t = convexTest(schema, modules);
    const paperId = await t.mutation(api.papers.submitPaper, submission);
    const queueId = await t.run(async ctx => {
      const row = await ctx.db.query("papersQueue").withIndex("by_paperId", q => q.eq("paperId", paperId)).unique();
      if (!row) throw new Error("Missing queue item");
      await ctx.db.patch("papersQueue", row._id, { status: "processing", stage: "peer_review" });
      return row._id;
    });
    await t.action(internal.reviewPipeline.runPeerReview, { paperId, queueId });
    const reviewed: Doc<"papers"> | null = await t.query(internal.papers.internalGetPaper, { id: paperId });
    expect(reviewed?.reviewVotes).toHaveLength(5);
    expect(new Set(reviewed?.reviewVotes?.map(vote => vote.agentId)).size).toBe(5);
    expect(reviewed?.reviewVotes?.filter(vote => vote.decision === "publish_now")).toHaveLength(3);
    await t.action(internal.reviewPipeline.runTally, { paperId, queueId });
    expect(await t.query(api.papers.getPaper, { id: paperId })).toMatchObject({ status: "accepted" });
  });

  it("claims work and schedules it atomically, then recovers a canceled job", async () => {
    const t = convexTest(schema, modules);
    const paperId = await t.mutation(api.papers.submitPaper, submission);
    const item = await t.mutation(internal.papersQueue.acquireNextPaperForReview, {});
    expect(item?.paperId).toBe(paperId);
    if (!item) throw new Error("Missing queue item");
    const jobId = await t.run(async ctx => {
      const row = await ctx.db.get("papersQueue", item.queueId);
      expect(row?.scheduledStageId).toBeDefined();
      if (!row?.scheduledStageId) throw new Error("Missing scheduled action");
      await ctx.scheduler.cancel(row.scheduledStageId);
      await ctx.db.patch("papersQueue", item.queueId, { processingStartedAt: Date.now() - 31 * 60_000 });
      return row.scheduledStageId;
    });
    expect(jobId).toBeDefined();
    await t.mutation(internal.papersQueue.acquireNextPaperForReview, {});
    const recovered = await t.run(ctx => ctx.db.get("papersQueue", item.queueId));
    expect(recovered).toMatchObject({ status: "pending", stageAttempts: 1 });
  });

  it("preserves an acceptance and its notification address on exhausted finalization", async () => {
    const t = convexTest(schema, modules);
    const paperId = await t.mutation(api.papers.submitPaper, {
      ...submission, notificationEmail: "author@example.invalid",
    });
    await t.mutation(internal.papers.updatePaperStatus, { paperId, status: "accepted", totalTokens: 1000 });
    const queue = await t.run(async ctx => {
      const row = await ctx.db.query("papersQueue").withIndex("by_paperId", q => q.eq("paperId", paperId)).unique();
      if (!row) throw new Error("Missing queue");
      await ctx.db.patch("papersQueue", row._id, { status: "processing", stage: "finalize", stageAttempts: 2 });
      return row._id;
    });
    await t.mutation(internal.papersQueue.releaseQueueItemAfterFailure, { queueId: queue, reason: "Email failed" });
    expect(await t.query(api.papers.getPaper, { id: paperId })).toMatchObject({ status: "accepted" });
    expect(await t.run(ctx => ctx.db.get("papersQueue", queue))).toMatchObject({
      status: "failed_finalize", notificationEmail: "author@example.invalid",
    });
    const retry = await t.mutation(internal.papersQueue.retryFailedPaper, { paperId });
    expect(retry.queueId).toBe(queue);
    expect(retry.stage).toBe("finalize");
  });

  it("reuses a delivery key until success and skips already delivered notifications", async () => {
    const t = convexTest(schema, modules);
    const paperId = await t.mutation(api.papers.submitPaper, submission);
    const notification = { paperId, status: "accepted" as const, recipient: "author@example.invalid" };
    const reservation = await t.mutation(internal.papers.reserveStatusNotification, notification);
    expect(reservation).toBeTruthy();
    expect(await t.mutation(internal.papers.reserveStatusNotification, notification)).toEqual(reservation);
    if (!reservation) throw new Error("Missing notification ID");
    await t.mutation(internal.papers.completeStatusNotification, { notificationId: reservation.notificationId });
    expect(await t.mutation(internal.papers.reserveStatusNotification, notification)).toBeNull();
  });

  it("requires reconciliation before retrying a notification outside the provider window", async () => {
    const t = convexTest(schema, modules);
    const paperId = await t.mutation(api.papers.submitPaper, submission);
    const notification = { paperId, status: "accepted" as const, recipient: "author@example.invalid" };
    const reservation = await t.mutation(internal.papers.reserveStatusNotification, notification);
    if (!reservation) throw new Error("Missing notification ID");
    await t.run(ctx => ctx.db.patch("notificationEvents", reservation.notificationId, {
      createdAt: Date.now() - 24 * 60 * 60_000,
    }));
    await expect(t.mutation(internal.papers.reserveStatusNotification, notification))
      .rejects.toThrow("NOTIFICATION_REQUIRES_DELIVERY_RECONCILIATION");
    await t.mutation(internal.papers.reconcileStatusNotification, {
      notificationId: reservation.notificationId, delivered: false,
    });
    const retry = await t.mutation(internal.papers.reserveStatusNotification, notification);
    expect(retry?.notificationId).toBe(reservation.notificationId);
    expect(retry?.idempotencyKey).not.toBe(reservation.idempotencyKey);
  });
});

describe("carbon ledger", () => {
  it("recomputes the latest included timestamp after removal and explicit rebuild", async () => {
    const t = convexTest(schema, modules);
    const [older, newer] = await t.run(async ctx => {
      const paper = {
        title: submission.title, authors: submission.authors, content: submission.content,
        tags: submission.tags, submittedAt: 1, totalTokens: 100,
      };
      const older = await ctx.db.insert("papers", { ...paper, status: "accepted", reviewedAt: 2 });
      const newer = await ctx.db.insert("papers", { ...paper, status: "rejected", reviewedAt: 3 });
      await ctx.db.insert("papers", { ...paper, status: "accepted", reviewedAt: 4, totalTokens: 0 });
      return [older, newer];
    });
    const read = async () => (await t.query(api.carbonLedger.getLedger, {})).snapshot;
    await t.mutation(internal.carbonLedger.backfillLedger, {});
    expect(await read()).toMatchObject({ paperCount: 2, totalTokens: 200, lastIncludedReviewedAt: 3 });

    await t.mutation(internal.papers.updatePaperStatus, { paperId: newer, status: "pending" });
    await t.mutation(internal.carbonLedger.refreshLedgerSnapshot, {});
    expect(await read()).toMatchObject({ paperCount: 1, totalTokens: 100, lastIncludedReviewedAt: 2 });

    // Simulate a previously stored stale maximum with unchanged contributions.
    await t.run(async ctx => {
      const totals = await ctx.db.query("carbonLedgerTotals").unique();
      if (!totals) throw new Error("Missing totals");
      await ctx.db.patch("carbonLedgerTotals", totals._id, { lastIncludedReviewedAt: 999 });
    });
    await t.action(internal.carbonLedger.rebuildLedgerSnapshot, {});
    expect(await read()).toMatchObject({ paperCount: 1, totalTokens: 100, lastIncludedReviewedAt: 2 });

    await t.mutation(internal.papers.redactPaperContent, {
      paperId: older,
      moderation: { blocked: true, overallSeverity: 1, categories: [], reason: "fixture", blockedAt: 5 },
    });
    await t.mutation(internal.carbonLedger.refreshLedgerSnapshot, {});
    expect(await read()).toMatchObject({ paperCount: 0, totalTokens: 0 });
    expect((await read())?.lastIncludedReviewedAt).toBeUndefined();
  });

  it("backfills legacy reviews and counts later edits, repeats and redaction correctly", async () => {
    const t = convexTest(schema, modules);
    const legacyId = await t.run(ctx => ctx.db.insert("papers", {
      title: submission.title, authors: submission.authors, content: submission.content, tags: submission.tags,
      submittedAt: 1, reviewedAt: 2, status: "accepted", totalTokens: 1000,
    }));
    await t.mutation(internal.carbonLedger.backfillLedger, {});
    const read = async () => (await t.query(api.carbonLedger.getLedger, {})).snapshot;
    expect(await read()).toMatchObject({ paperCount: 1, totalTokens: 1000 });
    const edit = { paperId: legacyId, status: "accepted" as const, totalTokens: 1200 };
    await t.mutation(internal.papers.updatePaperStatus, edit);
    await t.mutation(internal.papers.updatePaperStatus, edit);
    await t.mutation(internal.carbonLedger.refreshLedgerSnapshot, {});
    expect(await read()).toMatchObject({ paperCount: 1, totalTokens: 1200 });
    await t.mutation(internal.papers.redactPaperContent, {
      paperId: legacyId,
      moderation: { blocked: true, overallSeverity: 1, categories: [], reason: "fixture", blockedAt: 3 },
    });
    await t.mutation(internal.carbonLedger.refreshLedgerSnapshot, {});
    expect(await read()).toMatchObject({ paperCount: 0, totalTokens: 0 });
  });
});
