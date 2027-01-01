import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";

const HIGHLIGHT_LIMIT = 50;

const resetHighlightsToPending = async (ctx: { db: any }) => {
  for await (const entry of ctx.db.query("highlightedPapers").order("asc")) {
    await ctx.db.patch("highlightedPapers", entry._id, { dateHighlighted: undefined });
  }
};

export const reserveHighlightCandidate = internalMutation({
  args: {
    runId: v.optional(v.string()),
  },
  returns: v.union(
    v.null(),
    v.object({
      highlightId: v.id("highlightedPapers"),
      paperId: v.id("papers"),
    }),
  ),
  handler: async (ctx) => {
    const candidates = await ctx.db
      .query("highlightedPapers")
      .withIndex("by_dateHighlighted", (q) => q.eq("dateHighlighted", undefined))
      .order("asc")
      .take(HIGHLIGHT_LIMIT);

    const eligible: { _id: Id<"highlightedPapers">; paperId: Id<"papers"> }[] = [];
    for (const candidate of candidates) {
      const paper = await ctx.db.get("papers", candidate.paperId);
      if (!paper || paper.status !== "accepted") {
        continue;
      }
      eligible.push(candidate);
    }

    if (eligible.length === 0) {
      await resetHighlightsToPending(ctx);
      return null;
    }

    const chosen = eligible[Math.floor(Math.random() * eligible.length)];
    await ctx.db.patch("highlightedPapers", chosen._id, { dateHighlighted: Date.now() });
    return {
      highlightId: chosen._id,
      paperId: chosen.paperId,
    };
  },
});

export const markHighlightCandidateAsFailed = internalMutation({
  args: {
    highlightId: v.id("highlightedPapers"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("highlightedPapers", args.highlightId, { dateHighlighted: undefined });
    return null;
  },
});

export const ensureHighlightedPaperRecord = internalMutation({
  args: {
    paperId: v.id("papers"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("highlightedPapers")
      .withIndex("by_paperId", (q) => q.eq("paperId", args.paperId))
      .take(1);

    if (existing.length === 0) {
      await ctx.db.insert("highlightedPapers", {
        paperId: args.paperId,
        dateHighlighted: undefined,
      });
    }
    return null;
  },
});

export const hasPublicationPost = internalQuery({
  args: { paperId: v.id("papers") },
  returns: v.boolean(),
  handler: async (ctx, { paperId }) => {
    const event = await ctx.db.query("publishedEvents")
      .withIndex("by_key", q => q.eq("key", `${paperId}:new_publication`)).unique();
    return event !== null;
  },
});

export const recordPostOutcome = internalMutation({
  args: {
    postType: v.union(v.literal("new_publication"), v.literal("daily_highlight")),
    tweetType: v.optional(v.union(v.literal("new_publication"), v.literal("daily_highlight"))),
    paperId: v.optional(v.id("papers")),
    highlightId: v.optional(v.id("highlightedPapers")),
    externalPostId: v.optional(v.string()),
    tweetId: v.optional(v.string()),
    postBody: v.optional(v.string()),
    tweetBody: v.optional(v.string()),
    persona: v.string(),
    status: v.union(
      v.literal("drafted"),
      v.literal("failed_generation"),
      v.literal("success"),
      v.literal("failed"),
    ),
    error: v.optional(v.string()),
    runId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.postType === "new_publication" && args.paperId && args.status === "drafted") {
      const key = `${args.paperId}:${args.postType}`;
      const existingEvent = await ctx.db
        .query("publishedEvents")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();

      if (existingEvent) {
        return null;
      }

      await ctx.db.insert("publishedEvents", {
        key,
        paperId: args.paperId,
        postType: args.postType,
        createdAt: Date.now(),
      });
    }

    await ctx.db.insert("slopTweets", {
      postType: args.postType,
      tweetType: args.tweetType,
      paperId: args.paperId,
      highlightId: args.highlightId,
      externalPostId: args.externalPostId,
      tweetId: args.tweetId,
      postBody: args.postBody,
      tweetBody: args.tweetBody,
      persona: args.persona,
      createdAt: Date.now(),
      status: args.status,
      error: args.error,
      runId: args.runId,
    });

    if (args.postBody) {
      // Validation note: verifying this scheduled action is easiest via Convex logs/Devtools after recordPostOutcome returns.
      await ctx.scheduler.runAfter(0, internal.slopbotWebhook.triggerN8nPost, {
        postBody: args.postBody,
      });
    }
    return null;
  },
});
