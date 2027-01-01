import { validateSubmission } from "../shared/submission";
import { syncPaper } from "./archive";
import { query, mutation, internalMutation, internalQuery } from "./_generated/server";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  PUBLIC_PIPELINE_FAILURE_REASON,
  toPublicPipelineFailureReason,
} from "./paperPublicContract";

const statusValidator = v.union(
  v.literal("pending"),
  v.literal("under_review"),
  v.literal("accepted"),
  v.literal("rejected"),
);

const publicStatusValidator = v.union(v.literal("accepted"), v.literal("rejected"));

const reviewVoteValidator = v.object({
  agentId: v.string(),
  decision: v.union(
    v.literal("publish_now"),
    v.literal("publish_after_edits"),
    v.literal("reject"),
  ),
  reasoning: v.string(),
  cost: v.number(),
  promptTokens: v.optional(v.number()),
  completionTokens: v.optional(v.number()),
  cachedTokens: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
});

const moderationCategoryValidator = v.object({
  category: v.string(),
  severity: v.number(),
});

const moderationSummaryValidator = v.object({
  blocked: v.boolean(),
  overallSeverity: v.number(),
  categories: v.array(moderationCategoryValidator),
  reason: v.string(),
  blockedAt: v.number(),
  requestId: v.optional(v.string()),
});

const renderSectionValidator = v.object({
  title: v.string(),
  anchor: v.string(),
  level: v.number(),
  source: v.union(v.literal("explicit"), v.literal("inferred")),
});

const renderMetadataValidator = v.object({
  abstract: v.optional(v.string()),
  sections: v.array(renderSectionValidator),
});

const publishingEditorValidator = v.object({
  status: v.union(
    v.literal("completed"),
    v.literal("failed_fallback_original"),
  ),
  model: v.string(),
  editedAt: v.number(),
  attempts: v.number(),
  reason: v.optional(v.string()),
  cost: v.number(),
  promptTokens: v.optional(v.number()),
  completionTokens: v.optional(v.number()),
  cachedTokens: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
});

const paperProjectionFields = {
  _id: v.id("papers"),
  _creationTime: v.number(),
  title: v.string(),
  authors: v.string(),
  content: v.string(),
  renderContent: v.optional(v.string()),
  renderMetadata: v.optional(renderMetadataValidator),
  publishingEditor: v.optional(publishingEditorValidator),
  tags: v.array(v.string()),
  submittedAt: v.number(),
  status: statusValidator,
  reviewVotes: v.optional(v.array(reviewVoteValidator)),
  totalReviewCost: v.optional(v.number()),
  promptTokens: v.optional(v.number()),
  completionTokens: v.optional(v.number()),
  cachedTokens: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
  reviewedAt: v.optional(v.number()),
  moderation: v.optional(moderationSummaryValidator),
};

const publicPaperProjection = v.object({
  ...paperProjectionFields,
  pipelineFailureReason: v.optional(
    v.literal(PUBLIC_PIPELINE_FAILURE_REASON),
  ),
});

const internalPaperProjection = v.object({
  ...paperProjectionFields,
  pipelineFailureReason: v.optional(v.string()),
});

type PaperDoc = Doc<"papers">;
type PaperId = Id<"papers">;
type PublicPaperDoc = Omit<PaperDoc, "pipelineFailureReason"> & {
  pipelineFailureReason?: typeof PUBLIC_PIPELINE_FAILURE_REASON;
};

const isPublicPaper = (paper: PaperDoc) =>
  !paper.moderation?.blocked && (paper.status === "accepted" || paper.status === "rejected");

const toPublicPaper = (paper: PaperDoc): PublicPaperDoc => {
  const { pipelineFailureReason, ...publicFields } = paper;
  const publicFailureReason = toPublicPipelineFailureReason(
    pipelineFailureReason,
  );
  return publicFailureReason
    ? { ...publicFields, pipelineFailureReason: publicFailureReason }
    : publicFields;
};

export const submitPaper = mutation({
  args: {
    title: v.string(),
    authors: v.string(),
    content: v.string(),
    tags: v.array(v.string()),
    notificationEmail: v.optional(v.string()),
    confirmTerms: v.literal(true),
  },
  returns: v.id("papers"),
  handler: async (ctx, args) => {
    const result = validateSubmission(args);
    if (!result.ok) throw new Error(result.errors.join(". "));
    const input = result.input;
    const paperId = await ctx.db.insert("papers", {
      title: input.title,
      authors: input.authors,
      content: input.content,
      tags: input.tags,
      submittedAt: Date.now(),
      status: "pending",
    });

    const normalizedEmail = input.notificationEmail;

    await ctx.runMutation(internal.papersQueue.enqueuePaper, {
      paperId,
      notificationEmail: normalizedEmail?.length ? normalizedEmail : undefined,
    });
    return paperId;
  },
});

export const getPaper = query({
  args: { id: v.id("papers") },
  returns: v.union(publicPaperProjection, v.null()),
  handler: async (ctx, args) => {
    const paper = await ctx.db.get("papers", args.id);
    return paper && isPublicPaper(paper) ? toPublicPaper(paper) : null;
  },
});

export const internalGetPaper = internalQuery({
  args: { id: v.id("papers") },
  returns: v.union(internalPaperProjection, v.null()),
  handler: async (ctx, args) => {
    return await ctx.db.get("papers", args.id);
  },
});

export const listPapers = query({
  args: {
    status: v.optional(statusValidator),
    limit: v.optional(v.number()),
  },
  returns: v.array(publicPaperProjection),
  handler: async (ctx, args) => {
    const requestedLimit = args.limit ?? 20;
    const limit = Math.min(Math.max(requestedLimit, 1), 50);

    const statuses = args.status ? [args.status] : ["accepted", "rejected"] as const;
    const pages = await Promise.all(statuses.map(async (status) => {
      if (status !== "accepted" && status !== "rejected") return [];
      return await ctx.db
        .query("papers")
        .withIndex("by_status", (q) => q.eq("status", status))
        // Legacy papers may lack moderation metadata. Filter before limiting results.
        // eslint-disable-next-line @convex-dev/no-filter-in-query
        .filter((q) => q.neq(q.field("moderation.blocked"), true))
        .order("desc")
        .take(limit);
    }));
    return pages.flat()
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, limit)
      .map(toPublicPaper);
  },
});

export const listPublicPapersPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(publicStatusValidator),
  },
  returns: v.object({
    papers: v.array(publicPaperProjection),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const status = args.status ?? "accepted";
    const page = await ctx.db
      .query("papers")
      .withIndex("by_status", (q: any) => q.eq("status", status))
      .order("desc")
      .paginate(args.paginationOpts);

    const papers = page.page
      .filter((paper) => !paper.moderation?.blocked)
      .map(toPublicPaper);
    return {
      papers,
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});

export const listCommentedPapers = query({
  args: {
    status: v.optional(publicStatusValidator),
  },
  returns: v.array(publicPaperProjection),
  handler: async (ctx, args) => {
    const statusFilter = args.status ?? "accepted";
    const seenPaperIds = new Set<PaperId>();
    const uniquePaperIds: PaperId[] = [];

    const comments = await ctx.db.query("editorsComments").order("desc").collect();
    const commentRows = comments as Array<{ paperId: PaperId }>;

    for (const comment of commentRows) {
      if (!seenPaperIds.has(comment.paperId)) {
        seenPaperIds.add(comment.paperId);
        uniquePaperIds.push(comment.paperId);
      }
    }

    const papers: ReturnType<typeof toPublicPaper>[] = [];
    for (const paperId of uniquePaperIds) {
      const paper = await ctx.db.get("papers", paperId);
      if (!paper) continue;
      if (paper.moderation?.blocked) continue;
      if (paper.status !== statusFilter) continue;
      papers.push(toPublicPaper(paper));
    }

    return papers;
  },
});

export const updatePaperStatus = internalMutation({
  args: {
    paperId: v.id("papers"),
    status: statusValidator,
    reviewVotes: v.optional(v.array(reviewVoteValidator)),
    totalReviewCost: v.optional(v.number()),
    totalTokens: v.optional(v.number()),
    renderContent: v.optional(v.string()),
    renderMetadata: v.optional(renderMetadataValidator),
    publishingEditor: v.optional(publishingEditorValidator),
    pipelineFailureReason: v.optional(
      v.literal(PUBLIC_PIPELINE_FAILURE_REASON),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db.get("papers", args.paperId);
    const patch: Record<string, unknown> = { status: args.status };
    if (args.reviewVotes !== undefined) {
      patch.reviewVotes = args.reviewVotes;
    }
    if (args.totalReviewCost !== undefined) {
      patch.totalReviewCost = args.totalReviewCost;
    }
    if (args.totalTokens !== undefined) {
      patch.totalTokens = args.totalTokens;
    }
    if (args.renderContent !== undefined) {
      patch.renderContent = args.renderContent;
    }
    if (args.renderMetadata !== undefined) {
      patch.renderMetadata = args.renderMetadata;
    }
    if (args.publishingEditor !== undefined) {
      patch.publishingEditor = args.publishingEditor;
    }
    if (args.pipelineFailureReason !== undefined) {
      patch.pipelineFailureReason = args.pipelineFailureReason;
    }
    if (
      existing &&
      existing.reviewedAt === undefined &&
      (args.status === "accepted" || args.status === "rejected") &&
      !existing.moderation?.blocked
    ) {
      patch.reviewedAt = Date.now();
    }

    await ctx.db.patch("papers", args.paperId, patch);
    if (existing && (args.status === "accepted" || args.status === "rejected" || existing.status === "accepted" || existing.status === "rejected")) await syncPaper(ctx, args.paperId);
    return null;
  },
});

export const redactPaperContent = internalMutation({
  args: {
    paperId: v.id("papers"),
    moderation: moderationSummaryValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("papers", args.paperId, {
      title: "[REDACTED]",
      authors: "[REDACTED]",
      content: "[REDACTED]",
      renderContent: undefined,
      renderMetadata: undefined,
      publishingEditor: undefined,
      tags: [],
      status: "rejected",
      reviewVotes: [],
      totalReviewCost: 0,
      totalTokens: 0,
      moderation: args.moderation,
    });
    await syncPaper(ctx, args.paperId);
    return null;
  },
});

export const reserveStatusNotification = internalMutation({
  args: {
    paperId: v.id("papers"),
    status: publicStatusValidator,
    recipient: v.string(),
  },
  returns: v.union(v.object({
    notificationId: v.id("notificationEvents"),
    idempotencyKey: v.string(),
  }), v.null()),
  handler: async (ctx, args) => {
    const recipient = args.recipient.trim().toLowerCase();
    const key = `${args.paperId}:${args.status}:${recipient}`;
    const existing = await ctx.db.query("notificationEvents")
      .withIndex("by_key", q => q.eq("key", key)).unique();
    if (existing) {
      // Legacy rows were written after successful delivery.
      if (!existing.pending) return null;
      // Resend only retains keys for 24 hours. An old ambiguous send needs
      // operator reconciliation before it can safely be replayed.
      if (Date.now() - (existing.retryWindowStartedAt ?? existing.createdAt) >= 23 * 60 * 60_000) {
        throw new Error("NOTIFICATION_REQUIRES_DELIVERY_RECONCILIATION");
      }
      return {
        notificationId: existing._id,
        idempotencyKey: existing.retryWindowStartedAt
          ? `${existing._id}:${existing.retryWindowStartedAt}`
          : existing._id,
      };
    }
    const notificationId = await ctx.db.insert("notificationEvents", {
      key, paperId: args.paperId, status: args.status, recipient,
      createdAt: Date.now(), pending: true,
    });
    return { notificationId, idempotencyKey: notificationId };
  },
});

export const completeStatusNotification = internalMutation({
  args: { notificationId: v.id("notificationEvents") },
  returns: v.null(),
  handler: async (ctx, { notificationId }) => {
    await ctx.db.patch("notificationEvents", notificationId, { pending: false });
    return null;
  },
});

// Operator-only recovery after checking the provider's delivery history.
export const reconcileStatusNotification = internalMutation({
  args: { notificationId: v.id("notificationEvents"), delivered: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { notificationId, delivered }) => {
    const notification = await ctx.db.get("notificationEvents", notificationId);
    if (!notification?.pending) return null;
    if (delivered) {
      await ctx.db.patch("notificationEvents", notificationId, { pending: false });
    } else {
      await ctx.db.patch("notificationEvents", notificationId, { retryWindowStartedAt: Date.now() });
    }
    return null;
  },
});
