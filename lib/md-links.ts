// Markdown link scanning shared by the links gate (lib/gate/links.ts) and the render step that retargets links into the mode skill (lib/mode.ts).

/** Blank fenced blocks and code spans with spaces, so a link inside code is not seen and line numbers stay. */
export function prose(text: string) {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  const out = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
      out.push(blank(line));
    } else if (m) {
      fence = m[1];
      out.push(blank(line));
    } else {
      out.push(line);
    }
  }
  return out.join("\n").replace(/(`+)[\s\S]*?\1/g, blank);
}

export const LINK = /\]\(\s*(<[^>\n]*>|[^\s)]*)(?:\s+["'(][^)\n]*)?\)/g;

/** The path part of a link target, or null when the target is not a relative path. */
export function relativePath(raw: string) {
  const t = raw.replace(/^<|>$/g, "").replace(/[#?].*$/, "");
  if (t === "" || /^[a-z][a-z0-9+.-]*:/i.test(t) || /^[/~]/.test(t)) return null;
  if (!t.includes("/") && !/\.[a-z0-9]+$/i.test(t)) return null;
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
}

/** A rewrite of one relative link target. `path` is the decoded path part. Return the new path, or null to keep the link. */
type Retarget = (path: string) => string | null;

/**
 * `text` with the path part of every relative Markdown link that `retarget` answers replaced. Links in code are not
 * links, as in the links gate. The fragment, the query, the angle brackets and every other byte stay as they are.
 */
export function retargetLinks(text: string, retarget: Retarget): string {
  const found = prose(text);
  const edits: {at: number, end: number, to: string}[] = [];
  for (const m of found.matchAll(new RegExp(LINK.source, "gd"))) {
    const path = relativePath(m[1]);
    const to = path === null ? null : retarget(path);
    if (to === null) continue;
    const [at, end] = m.indices![1];
    const angle = m[1].startsWith("<");
    const tail = m[1].slice(angle ? 1 : 0, angle ? -1 : undefined).replace(/^[^#?]*/, "");
    edits.push({ at, end, to: angle ? `<${to}${tail}>` : `${encodeURI(to)}${tail}` });
  }
  let out = text;
  for (const e of edits.reverse()) out = out.slice(0, e.at) + e.to + out.slice(e.end);
  return out;
}
