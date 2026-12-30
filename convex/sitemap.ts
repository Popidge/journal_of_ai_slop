import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { cachedPart, lastSummary, PART_SIZE, progress } from "./archive";
import { summaryFields } from "./schema";

export const cache = internalQuery({
  args: { part: v.number() },
  returns: v.object({
    revision: v.number(),
    fileId: v.union(v.null(), v.id("_storage")),
  }),
  handler: async (ctx, { part }) => {
    const row = await cachedPart(ctx, part);
    return { revision: row?.revision ?? 0, fileId: row?.fileId ?? null };
  },
});

// A concurrent publication or crawl may win while XML is being rendered.
export const storePart = internalMutation({
  args: { part: v.number(), revision: v.number(), fileId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await cachedPart(ctx, args.part);
    if ((row?.revision ?? 0) !== args.revision || row?.fileId) {
      await ctx.storage.delete(args.fileId);
    } else if (row) {
      await ctx.db.patch("sitemapParts", row._id, { fileId: args.fileId });
    } else {
      await ctx.db.insert("sitemapParts", args);
    }
    return null;
  },
});

export const partCount = internalQuery({
  args: {},
  returns: v.union(v.number(), v.null()),
  handler: async (ctx) => {
    if (!(await progress(ctx))?.ready) return null;
    const last = (await lastSummary(ctx))?.sitemapPosition ?? 0;
    return Math.floor(last / PART_SIZE) + 1;
  },
});

export const part = internalQuery({
  args: { part: v.number() },
  returns: v.array(
    v.object({
      ...summaryFields,
      _id: v.id("paperSummaries"),
      _creationTime: v.number(),
    }),
  ),
  handler: async (ctx, { part }) => {
    const start = part * PART_SIZE;
    return ctx.db
      .query("paperSummaries")
      .withIndex("by_sitemapPosition", (q) =>
        q
          .gte("sitemapPosition", start)
          .lt("sitemapPosition", start + PART_SIZE),
      )
      .take(PART_SIZE);
  },
});

// Serve the existing file while the first backfill is running.
export const SITEMAP_METADATA_NAME = "latest";
export const getSitemapMetadataByName = internalQuery({
  args: {
    name: v.string(),
  },
  returns: v.union(
    v.null(),
    v.object({
      name: v.string(),
      fileId: v.id("_storage"),
      generatedAt: v.number(),
      hash: v.string(),
      entryCount: v.number(),
      contentLength: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const docs = await ctx.db
      .query("sitemaps")
      .withIndex("by_name", (q) => q.eq("name", args.name))
      .order("desc")
      .take(1);

    if (docs.length === 0) {
      return null;
    }

    const doc = docs[0];
    return {
      name: doc.name,
      fileId: doc.fileId,
      generatedAt: doc.generatedAt,
      hash: doc.hash,
      entryCount: doc.entryCount,
      contentLength: doc.contentLength,
    };
  },
});
