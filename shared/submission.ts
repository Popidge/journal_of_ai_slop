export const AVAILABLE_TAGS = [
  "Actually Academic",
  "Pseudo academic",
  "Nonsense",
  "Pure Slop",
  "🤷‍♂️",
] as const;

export const LLM_SIGNIFIERS = [
  "GPT",
  "Claude",
  "Gemini",
  "Grok",
  "LLaMA",
  "Llama",
  "Bard",
  "Kimi",
  "Minimax",
  "Phi",
  "Qwen",
  "GLM",
  "DeepSeek",
  "Mistral",
  "Mixtral",
  "Gemma",
  "Command",
  "Nova",
  "Jamba",
] as const;

export const CONTENT_CHARACTER_LIMIT = 19000;
export const isAvailableTag = (
  value: string,
): value is (typeof AVAILABLE_TAGS)[number] =>
  AVAILABLE_TAGS.some((tag) => tag === value);

export const includesLlmAuthor = (authors: string): boolean =>
  LLM_SIGNIFIERS.some((model) =>
    authors.toLowerCase().includes(model.toLowerCase()),
  );


export type SubmissionInput = {
  title: string;
  authors: string;
  content: string;
  tags: string[];
  notificationEmail?: string;
  confirmTerms: true;
};

export function validateSubmission(value: unknown):
  { ok: true; input: SubmissionInput } | { ok: false; errors: string[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, errors: ["Expected a submission object"] };
  }
  const body = value as Record<string, unknown>;
  const errors: string[] = [];
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const authors = typeof body.authors === "string" ? body.authors.trim() : "";
  const content = typeof body.content === "string" ? body.content.trim() : "";
  const tags: string[] = [];
  const email = typeof body.notificationEmail === "string" ? body.notificationEmail.trim() : undefined;

  if (!title) errors.push("Title is required");
  if (!authors) errors.push("Authors are required");
  else if (!includesLlmAuthor(authors)) errors.push("Authors must mention at least one AI model such as GPT-4, Claude, or Gemini");
  if (!content) errors.push("Content is required");
  else if (typeof body.content === "string" && body.content.length > CONTENT_CHARACTER_LIMIT) {
    errors.push(`Content must be ${CONTENT_CHARACTER_LIMIT.toLocaleString()} characters or fewer`);
  }
  if (!Array.isArray(body.tags)) errors.push("Tags must be an array");
  else if (!body.tags.length) errors.push("At least one tag is required");
  else {
    for (const tag of body.tags) {
      if (typeof tag !== "string" || !isAvailableTag(tag)) errors.push(typeof tag === "string" ? "Invalid tags: " + tag : "Tags must be strings");
      else tags.push(tag);
    }
  }
  if (body.notificationEmail !== undefined && typeof body.notificationEmail !== "string") {
    errors.push("Notification email must be a valid email address");
  } else if (email && !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(email)) {
    errors.push("Notification email must be a valid email address");
  }
  if (body.confirmTerms !== true) errors.push("You must confirm the terms and conditions");
  if (errors.length) return { ok: false, errors };
  return { ok: true, input: { title, authors, content, tags, notificationEmail: email || undefined, confirmTerms: true } };
}
