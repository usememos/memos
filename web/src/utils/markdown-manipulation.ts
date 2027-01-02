// Utilities for manipulating markdown strings using AST parsing
// Uses the editor's syntax tree for accurate task detection that properly handles code blocks

import { visit } from "@usememos/editor";
import { parseMemoAst } from "@/lib/memo-ast";

interface TaskInfo {
  lineNumber: number;
  checked: boolean;
}

// Extract all task list items from markdown using AST parsing
// This correctly ignores task-like patterns inside code blocks
function extractTasksFromAst(markdown: string): TaskInfo[] {
  const tasks: TaskInfo[] = [];

  visit(parseMemoAst(markdown), (node) => {
    // Only process actual task list items (those with a checkbox); a list item's first line holds its marker
    if (node.type === "listItem" && node.task && node.lines) {
      tasks.push({
        lineNumber: node.lines.start - 1, // Convert to 0-based
        checked: node.checked,
      });
    }
  });

  return tasks;
}

export function getTaskLineNumber(markdown: string, taskIndex: number): number {
  const tasks = extractTasksFromAst(markdown);

  if (taskIndex < 0 || taskIndex >= tasks.length) {
    return -1;
  }

  return tasks[taskIndex].lineNumber;
}

export interface TaskItem {
  lineNumber: number;
  taskIndex: number;
  checked: boolean;
  content: string;
  indentation: number;
}

/**
 * Slugify a string into a URL-friendly anchor ID. Keeps Unicode letters, digits and combining
 * marks, so non-Latin headings stay readable and scripts that write vowels as combining marks
 * (Devanagari, Thai, Arabic) are not reduced to their bare consonants.
 */
export function slugify(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * How headings were slugified before anchors kept Unicode: every non-ASCII character was dropped,
 * so "## Café" was `#caf`. Those anchors are in the wild — the outline writes the fragment into the
 * address bar, so they have been shared and bookmarked since v0.27.0.
 */
function legacySlugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * The anchor a URL fragment names, without its leading `#`. A fragment that is not valid
 * percent-encoding, such as a typed `#50%`, is taken as written instead of throwing.
 */
export function decodeAnchorFragment(fragment: string): string {
  const value = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resolve an in-page fragment to its element, retrying against the pre-Unicode slug scheme so
 * anchors minted by older versions still land.
 */
export function findAnchorTarget(root: ParentNode, fragment: string): Element | null {
  if (!fragment) return null;

  const direct = root.querySelector(`#${CSS.escape(fragment)}`);
  if (direct) return direct;

  const slugCounts = new Map<string, number>();
  for (const heading of root.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    const baseSlug = legacySlugify(heading.textContent ?? "");
    if (!baseSlug) continue;

    const count = slugCounts.get(baseSlug) ?? 0;
    slugCounts.set(baseSlug, count + 1);
    const slug = count === 0 ? baseSlug : `${baseSlug}-${count}`;
    if (slug === fragment) return heading;
  }
  return null;
}

/** Find the rendered content container for a specific memo resource. */
export function findMemoContentRoot(root: ParentNode, memoName: string): Element | null {
  for (const memoContent of root.querySelectorAll("[data-memo-content]")) {
    if (memoContent.getAttribute("data-memo-name") === memoName) return memoContent;
  }
  return null;
}

/** Resolve a fragment inside one memo before falling back to page-level targets such as comments. */
export function findMemoAnchorTarget(root: ParentNode, memoName: string, fragment: string): Element | null {
  const memoContent = findMemoContentRoot(root, memoName);
  return (memoContent && findAnchorTarget(memoContent, fragment)) ?? findAnchorTarget(root, fragment);
}

/** Create a document-scoped generator that prevents generated suffixes from colliding with reserved or literal slugs. */
export function createUniqueSlugGenerator(reservedSlugs: Iterable<string> = []): (baseSlug: string) => string {
  const usedSlugs = new Set(reservedSlugs);

  return (baseSlug: string) => {
    let slug = baseSlug;
    let suffix = 0;
    while (usedSlugs.has(slug)) {
      suffix += 1;
      slug = `${baseSlug}-${suffix}`;
    }
    usedSlugs.add(slug);
    return slug;
  };
}

export function extractTasks(markdown: string): TaskItem[] {
  const lines = markdown.split("\n");
  const tasks: TaskItem[] = [];
  let taskIndex = 0;

  visit(parseMemoAst(markdown), (node) => {
    if (node.type === "listItem" && node.task && node.lines) {
      const lineNumber = node.lines.start - 1;
      const line = lines[lineNumber];

      // Extract indentation
      const indentMatch = line.match(/^(\s*)/);
      const indentation = indentMatch ? indentMatch[1].length : 0;

      // Extract content (text after the checkbox)
      const contentMatch = line.match(/^\s*[-*+]\s+\[[ xX]\]\s+(.*)/);
      const content = contentMatch ? contentMatch[1] : "";

      tasks.push({
        lineNumber,
        taskIndex: taskIndex++,
        checked: node.checked,
        content,
        indentation,
      });
    }
  });

  return tasks;
}
