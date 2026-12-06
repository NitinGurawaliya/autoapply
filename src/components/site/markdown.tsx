import type { ReactNode } from "react";

// The small part of Markdown the blog and the legal pages use, turned into the page's own type styles: "## " and
// "### " headings, paragraphs, "- " and "1. " lists, "> " quotes, **bold**, *italic*, `code` and [links](url).
// Written here rather than taken from a library: the files are ours, so there is no HTML to pass through or clean.

const INLINE = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|\/|mailto:)[^)\s]*\))/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (part.startsWith("**")) return <strong key={index} className="font-semibold">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={index} className="rounded-tag bg-sunk px-1 type-meta">{part.slice(1, -1)}</code>;
    if (part.startsWith("[")) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part) ?? [];
      const outside = /^https?:/.test(href ?? "");
      return (
        <a key={index} href={href} className="underline decoration-1 underline-offset-4" {...(outside ? { rel: "noopener noreferrer", target: "_blank" } : {})}>
          {label}
        </a>
      );
    }
    if (part.startsWith("*") && part.length > 2) return <em key={index}>{part.slice(1, -1)}</em>;
    return part;
  });
}

type Block = { kind: "h2" | "h3" | "p" | "quote"; text: string } | { kind: "ul" | "ol"; items: string[] };

function blocks(source: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "p", text: para.join(" ") });
    para = [];
  };
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const item = /^\s*(?:[-*]|(\d+)\.)\s+(.*)$/.exec(line);
    const last = out[out.length - 1];
    if (!line.trim()) {
      flush();
    } else if (line.startsWith("### ") || line.startsWith("## ") || line.startsWith("> ")) {
      flush();
      if (line.startsWith("### ")) out.push({ kind: "h3", text: line.slice(4) });
      else if (line.startsWith("## ")) out.push({ kind: "h2", text: line.slice(3) });
      else out.push({ kind: "quote", text: line.slice(2) });
    } else if (item) {
      const kind = item[1] ? "ol" : "ul";
      if (!para.length && last && last.kind === kind) {
        last.items.push(item[2]);
      } else {
        flush();
        out.push({ kind, items: [item[2]] });
      }
    } else if (/^\s{2,}\S/.test(raw) && !para.length && last && "items" in last) {
      // An indented line under a list item continues that item.
      last.items[last.items.length - 1] += ` ${line.trim()}`;
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return out;
}

/** An article's text. `size` is the reading size: "post" for the blog, "page" for the legal pages. */
export function Markdown({ source, size = "post" }: { source: string; size?: "post" | "page" }) {
  const text = size === "post" ? "type-section font-normal leading-relaxed" : "type-body";
  return (
    <div className="flex flex-col">
      {blocks(source).map((block, index) => {
        if (!("items" in block) && block.kind === "h2") return <h2 key={index} className="m-0 mt-10 mb-3 type-heading first:mt-0">{inline(block.text)}</h2>;
        if (!("items" in block) && block.kind === "h3") return <h3 key={index} className="m-0 mt-7 mb-2 type-section">{inline(block.text)}</h3>;
        if (!("items" in block) && block.kind === "quote") return <blockquote key={index} className={`m-0 mb-5 border-l border-line-strong pl-4 text-muted-foreground ${text}`}>{inline(block.text)}</blockquote>;
        if (!("items" in block)) return <p key={index} className={`m-0 mb-5 ${text}`}>{inline(block.text)}</p>;
        const List = block.kind;
        return (
          <List key={index} className={`m-0 mb-5 flex flex-col gap-2 pl-5 ${block.kind === "ul" ? "list-disc" : "list-decimal"} ${text}`}>
            {block.items.map((item, at) => (
              <li key={at}>{inline(item)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
