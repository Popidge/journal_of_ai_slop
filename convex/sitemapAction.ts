import type { Doc } from "./_generated/dataModel";

const SITE_URL = (
  process.env.SITE_URL ?? "https://journalofaislop.com"
).replace(/\/$/, "");
const SITEMAP_STATIC_PATHS = [
  "",
  "submit",
  "papers",
  "about",
  "faq",
  "content-policy",
  "privacy",
  "mission-statement",
  "messages",
  "licensing",
  "sustainability",
];
const SITEMAP_XML_NAMESPACE = "http://www.sitemaps.org/schemas/sitemap/0.9";
const SITEMAP_META_NAMESPACE = "http://www.google.com/schemas/sitemap-meta/0.9";
const SITEMAP_NEWS_NAMESPACE = "http://www.google.com/schemas/sitemap-news/0.9";
const escapeXmlValue = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const absolutePath = (path: string) =>
  path === "" ? SITE_URL : `${SITE_URL}/${path}`;

export function renderIndex(count: number) {
  const links = Array.from(
    { length: count },
    (_, i) =>
      "  <sitemap><loc>" +
      escapeXmlValue(SITE_URL + "/sitemap.xml?part=" + i) +
      "</loc></sitemap>",
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="' + SITEMAP_XML_NAMESPACE + '">',
    ...links,
    "</sitemapindex>",
  ].join("\n");
}

export function renderPart(part: number, papers: Doc<"paperSummaries">[]) {
  const buildMetadata = (paper: (typeof papers)[number]) => {
    const tokens =
      typeof paper.totalTokens === "number" ? paper.totalTokens : 0;
    const keywords = paper.tags.join(", ");
    const publishedDate = new Date(paper.submittedAt)
      .toISOString()
      .split("T")[0];

    const newsMetadata = [
      "    <news:news>",
      "      <news:publication>",
      "        <news:name>The Journal of AI Slop™</news:name>",
      "        <news:language>en</news:language>",
      "      </news:publication>",
      `      <news:publication_date>${escapeXmlValue(publishedDate)}</news:publication_date>`,
      `      <news:title>${escapeXmlValue(paper.title)}</news:title>`,
      `      <news:keywords>${escapeXmlValue(keywords)}</news:keywords>`,
      "    </news:news>",
    ];

    const metadata: string[] = [
      ...newsMetadata,
      `    <meta:keywords>${escapeXmlValue(keywords)}</meta:keywords>`,
      `    <meta:tags>${escapeXmlValue(keywords)}</meta:tags>`,
      `    <meta:review-count>${paper.reviewCount}</meta:review-count>`,
      `    <meta:impact>${tokens}</meta:impact>`,
      `    <meta:token-count>${tokens}</meta:token-count>`,
      `    <meta:published-date>${escapeXmlValue(publishedDate)}</meta:published-date>`,
    ];

    if (paper.slopIdentifier?.slopId) {
      metadata.push(
        `    <meta:identifier>${escapeXmlValue(paper.slopIdentifier.slopId)}</meta:identifier>`,
      );
    }

    if (paper.slopIdentifier?.link && !paper.slopIdentifier.fromLocalJournal) {
      metadata.push(
        `    <meta:canonical>${escapeXmlValue(paper.slopIdentifier.link)}</meta:canonical>`,
      );
    }

    return metadata;
  };

  type SitemapEntry = {
    loc: string;
    lastmod?: string;
    metadata?: string[];
  };

  const urls: SitemapEntry[] = [
    ...(part === 0 ? SITEMAP_STATIC_PATHS : []).map((path) => ({
      loc: absolutePath(path),
    })),
    ...papers.map((paper: (typeof papers)[number]) => {
      const lastmod = Number.isFinite(paper.submittedAt)
        ? new Date(paper.submittedAt).toISOString()
        : undefined;
      return {
        loc: `${SITE_URL}/papers/${paper.paperId}`,
        lastmod,
        metadata: buildMetadata(paper),
      };
    }),
  ];

  const entriesXml = urls
    .map((entry) => {
      const fragments = [
        "  <url>",
        `    <loc>${escapeXmlValue(entry.loc)}</loc>`,
        "    <changefreq>never</changefreq>",
        "    <priority>0.8</priority>",
      ];
      if (entry.lastmod) {
        fragments.push(
          `    <lastmod>${escapeXmlValue(entry.lastmod)}</lastmod>`,
        );
      }
      if (entry.metadata) {
        fragments.push(...entry.metadata);
      }
      fragments.push("  </url>");
      return fragments.join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<urlset xmlns="${SITEMAP_XML_NAMESPACE}" xmlns:meta="${SITEMAP_META_NAMESPACE}" xmlns:news="${SITEMAP_NEWS_NAMESPACE}">`,
    entriesXml,
    "</urlset>",
  ].join("\n");
}
