import { action, internalAction, internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";

const DEFAULT_LABEL = "default";
const STRIPE_CLIMATE_GBP_PER_CO2_KG = 1;
const SOLAR_AID_GBP_PER_KWH = 0.3;

const offsetTypeValidator = v.union(
  v.literal("carbon_removal"),
  v.literal("renewable_energy"),
  v.literal("other"),
);

const snapshotProjection = v.object({
  _id: v.id("carbonLedgerSnapshots"),
  _creationTime: v.number(),
  label: v.string(),
  calculatedAt: v.number(),
  lastIncludedReviewedAt: v.optional(v.number()),
  paperCount: v.number(),
  totalTokens: v.number(),
  energyPerTokenWh: v.number(),
  co2PerWh: v.number(),
  totalEnergyWh: v.number(),
  totalEnergyKWh: v.number(),
  totalCo2g: v.number(),
  totalCo2kg: v.number(),
  stripeClimateDueGbp: v.number(),
  solarAidDueGbp: v.number(),
});

const offsetProjection = v.object({
  _id: v.id("carbonOffsets"),
  _creationTime: v.number(),
  organization: v.string(),
  offsetType: offsetTypeValidator,
  amountGbp: v.number(),
  purchasedAt: v.number(),
  receiptUrl: v.optional(v.string()),
  receiptLabel: v.optional(v.string()),
  notes: v.optional(v.string()),
  co2KgClaimed: v.optional(v.number()),
  energyKWhClaimed: v.optional(v.number()),
  createdAt: v.number(),
});

const ledgerProjection = v.object({
  snapshot: v.union(snapshotProjection, v.null()),
  offsets: v.array(offsetProjection),
  totalOffsetGbp: v.number(),
  totalCarbonRemovalGbp: v.number(),
  totalRenewableEnergyGbp: v.number(),
  totalCo2KgClaimed: v.number(),
  totalEnergyKWhClaimed: v.number(),
  remainingStripeClimateGbp: v.number(),
  remainingSolarAidGbp: v.number(),
  remainingTotalGbp: v.number(),
});

const calculateSnapshot = (params: {
  label: string;
  calculatedAt: number;
  lastIncludedReviewedAt?: number;
  paperCount: number;
  totalTokens: number;
  energyPerTokenWh: number;
  co2PerWh: number;
}) => {
  const totalEnergyWh = params.totalTokens * params.energyPerTokenWh;
  const totalEnergyKWh = totalEnergyWh / 1000;
  const totalCo2g = totalEnergyWh * params.co2PerWh;
  const totalCo2kg = totalCo2g / 1000;

  return {
    ...params,
    totalEnergyWh,
    totalEnergyKWh,
    totalCo2g,
    totalCo2kg,
    stripeClimateDueGbp: totalCo2kg * STRIPE_CLIMATE_GBP_PER_CO2_KG,
    solarAidDueGbp: totalEnergyKWh * SOLAR_AID_GBP_PER_KWH,
  };
};

export const getLedger = query({
  args: {},
  returns: ledgerProjection,
  handler: async (ctx) => {
    const snapshots = await ctx.db
      .query("carbonLedgerSnapshots")
      .withIndex("by_label", (q) => q.eq("label", DEFAULT_LABEL))
      .order("desc")
      .take(1);
    const snapshot = snapshots[0] ?? null;
    const offsets = await ctx.db
      .query("carbonOffsets")
      .withIndex("by_purchasedAt")
      .order("desc")
      .collect();

    const totalOffsetGbp = offsets.reduce((sum, offset) => sum + offset.amountGbp, 0);
    const totalCarbonRemovalGbp = offsets
      .filter((offset) => offset.offsetType === "carbon_removal")
      .reduce((sum, offset) => sum + offset.amountGbp, 0);
    const totalRenewableEnergyGbp = offsets
      .filter((offset) => offset.offsetType === "renewable_energy")
      .reduce((sum, offset) => sum + offset.amountGbp, 0);
    const totalCo2KgClaimed = offsets.reduce((sum, offset) => sum + (offset.co2KgClaimed ?? 0), 0);
    const totalEnergyKWhClaimed = offsets.reduce((sum, offset) => sum + (offset.energyKWhClaimed ?? 0), 0);
    const remainingStripeClimateGbp = Math.max(
      (snapshot?.stripeClimateDueGbp ?? 0) - totalCarbonRemovalGbp,
      0,
    );
    const remainingSolarAidGbp = Math.max(
      (snapshot?.solarAidDueGbp ?? 0) - totalRenewableEnergyGbp,
      0,
    );

    return {
      snapshot,
      offsets,
      totalOffsetGbp,
      totalCarbonRemovalGbp,
      totalRenewableEnergyGbp,
      totalCo2KgClaimed,
      totalEnergyKWhClaimed,
      remainingStripeClimateGbp,
      remainingSolarAidGbp,
      remainingTotalGbp: remainingStripeClimateGbp + remainingSolarAidGbp,
    };
  },
});

async function latestIncludedReviewedAt(ctx: MutationCtx): Promise<number | undefined> {
  const latest = await Promise.all((["accepted", "rejected"] as const).map(status =>
    ctx.db.query("papers")
      .withIndex("by_status_reviewedAt", q =>
        q.eq("status", status).gt("reviewedAt", undefined))
      // The index starts at the latest reviewed paper; skip ineligible rows
      // without requiring a new materialized index for this infrequent lookup.
      // eslint-disable-next-line @convex-dev/no-filter-in-query
      .filter(q => q.and(
        q.neq(q.field("moderation.blocked"), true),
        q.gt(q.field("totalTokens"), 0),
      ))
      .order("desc")
      .first()
  ));
  const timestamps = latest.flatMap(paper => paper?.reviewedAt === undefined ? [] : [paper.reviewedAt]);
  return timestamps.length ? Math.max(...timestamps) : undefined;
}

// The contribution is tracked independently of the review timestamp. This
// makes replay and later editing idempotent, including during backfill.
export async function syncLedgerContribution(ctx: MutationCtx, paper: Doc<"papers">) {
  const eligible = (paper.status === "accepted" || paper.status === "rejected")
    && !paper.moderation?.blocked && typeof paper.reviewedAt === "number";
  const tokens = eligible && typeof paper.totalTokens === "number" && paper.totalTokens > 0
    ? paper.totalTokens : 0;
  const existing = await ctx.db.query("carbonLedgerContributions")
    .withIndex("by_paperId", q => q.eq("paperId", paper._id)).unique();
  const previous = existing?.tokens ?? 0;
  if (previous === tokens) return;

  const totals = await getOrCreateTotals(ctx);
  const reviewedAt = paper.reviewedAt;
  const lastIncludedReviewedAt = tokens > 0 && reviewedAt !== undefined
    ? Math.max(totals.lastIncludedReviewedAt ?? reviewedAt, reviewedAt)
    : await latestIncludedReviewedAt(ctx);
  await ctx.db.patch("carbonLedgerTotals", totals._id, {
    totalTokens: totals.totalTokens + tokens - previous,
    paperCount: totals.paperCount + Number(tokens > 0) - Number(previous > 0),
    lastIncludedReviewedAt,
  });
  if (existing && tokens === 0) await ctx.db.delete("carbonLedgerContributions", existing._id);
  else if (existing) await ctx.db.patch("carbonLedgerContributions", existing._id, { tokens });
  else await ctx.db.insert("carbonLedgerContributions", { paperId: paper._id, tokens });
}

async function getOrCreateTotals(ctx: MutationCtx) {
  const existing = await ctx.db.query("carbonLedgerTotals").unique();
  if (existing) return existing;
  const initial = { paperCount: 0, totalTokens: 0, ready: false, cursor: null };
  const id = await ctx.db.insert("carbonLedgerTotals", initial);
  return { ...initial, _id: id, lastIncludedReviewedAt: undefined };
}

async function writeSnapshot(ctx: MutationCtx) {
  const totals = await getOrCreateTotals(ctx);
  if (!totals.ready) return;
  const impact = await ctx.db.query("environmentalImpactValues")
    .withIndex("by_label", q => q.eq("label", DEFAULT_LABEL)).first();
  const snapshot = calculateSnapshot({
    label: DEFAULT_LABEL,
    calculatedAt: Date.now(),
    lastIncludedReviewedAt: totals.lastIncludedReviewedAt,
    paperCount: totals.paperCount,
    totalTokens: totals.totalTokens,
    energyPerTokenWh: impact?.energyPerTokenWh ?? 0,
    co2PerWh: impact?.co2PerWh ?? 0,
  });
  const existing = await ctx.db.query("carbonLedgerSnapshots")
    .withIndex("by_label", q => q.eq("label", DEFAULT_LABEL)).first();
  if (existing) await ctx.db.patch("carbonLedgerSnapshots", existing._id, snapshot);
  else await ctx.db.insert("carbonLedgerSnapshots", snapshot);
}

export const backfillLedger = internalMutation({
  args: { continueAutomatically: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, { continueAutomatically = true }) => {
    const totals = await getOrCreateTotals(ctx);
    if (totals.ready) return true;
    const page = await ctx.db.query("papers").paginate({
      cursor: totals.cursor, numItems: 25, maximumBytesRead: 2_000_000,
    });
    for (const paper of page.page) await syncLedgerContribution(ctx, paper);
    await ctx.db.patch("carbonLedgerTotals", totals._id, {
      ready: page.isDone,
      cursor: page.isDone ? null : page.continueCursor,
    });
    if (page.isDone) {
      // Recompute from eligible papers even when every contribution was unchanged.
      await ctx.db.patch("carbonLedgerTotals", totals._id, {
        lastIncludedReviewedAt: await latestIncludedReviewedAt(ctx),
      });
      await writeSnapshot(ctx);
    }
    else if (continueAutomatically) {
      await ctx.scheduler.runAfter(250, internal.carbonLedger.backfillLedger, {});
    }
    return page.isDone;
  },
});

export const refreshLedgerSnapshot = internalMutation({
  args: { rebuild: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { rebuild }) => {
    const totals = await getOrCreateTotals(ctx);
    if (rebuild && totals.ready) {
      await ctx.db.patch("carbonLedgerTotals", totals._id, { ready: false, cursor: null });
    }
    if (rebuild) {
      // The explicit rebuild action drives batches and waits for the snapshot.
      // If interrupted, the next daily calculation can resume the checkpoint.
      return null;
    }
    if (!totals.ready) {
      await ctx.scheduler.runAfter(0, internal.carbonLedger.backfillLedger, {});
    } else {
      await writeSnapshot(ctx);
    }
    return null;
  },
});

export const recordOffset = mutation({
  args: {
    adminKey: v.string(),
    organization: v.string(),
    offsetType: offsetTypeValidator,
    amountGbp: v.number(),
    purchasedAt: v.number(),
    receiptUrl: v.optional(v.string()),
    receiptLabel: v.optional(v.string()),
    notes: v.optional(v.string()),
    co2KgClaimed: v.optional(v.number()),
    energyKWhClaimed: v.optional(v.number()),
  },
  returns: v.id("carbonOffsets"),
  handler: async (ctx, args) => {
    const configuredAdminKey = process.env.CARBON_LEDGER_ADMIN_KEY;
    if (!configuredAdminKey || args.adminKey !== configuredAdminKey) {
      throw new Error("Unauthorized carbon ledger offset entry.");
    }

    return await ctx.db.insert("carbonOffsets", {
      organization: args.organization.trim(),
      offsetType: args.offsetType,
      amountGbp: args.amountGbp,
      purchasedAt: args.purchasedAt,
      receiptUrl: args.receiptUrl?.trim() || undefined,
      receiptLabel: args.receiptLabel?.trim() || undefined,
      notes: args.notes?.trim() || undefined,
      co2KgClaimed: args.co2KgClaimed,
      energyKWhClaimed: args.energyKWhClaimed,
      createdAt: Date.now(),
    });
  },
});

export const recalculateDailyLedger = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.runMutation(internal.carbonLedger.refreshLedgerSnapshot, {});
    return null;
  },
});

export const rebuildLedgerSnapshot = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.runMutation(internal.carbonLedger.refreshLedgerSnapshot, { rebuild: true });
    let ready: boolean = false;
    while (!ready) {
      ready = await ctx.runMutation(internal.carbonLedger.backfillLedger, { continueAutomatically: false });
    }
    return null;
  },
});

export const rebuildLedgerSnapshotPublic = action({
  args: {
    adminKey: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const configuredAdminKey = process.env.CARBON_LEDGER_ADMIN_KEY;
    if (!configuredAdminKey || args.adminKey !== configuredAdminKey) {
      throw new Error("Unauthorized carbon ledger rebuild.");
    }

    await ctx.runAction(internal.carbonLedger.rebuildLedgerSnapshot, {});
    return null;
  },
});
