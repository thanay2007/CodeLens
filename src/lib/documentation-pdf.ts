import type { Definition, PhrasingContent, RootContent } from "mdast";
import pdfMake from "pdfmake/build/pdfmake";
import fonts from "pdfmake/build/vfs_fonts";
import type {
  Content,
  ContentText,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

pdfMake.addVirtualFileSystem(fonts);

function pdfLink(url: string) {
  try {
    const link = new URL(url);
    return link.protocol === "https:" || link.protocol === "http:"
      ? link.href
      : undefined;
  } catch {
    return undefined;
  }
}

function guideContent(markdown: string, repository: string): Content[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const definitions = new Map(
    tree.children
      .filter((node): node is Definition => node.type === "definition")
      .map((node) => [node.identifier, node.url]),
  );

  function inline(nodes: PhrasingContent[], href?: string): ContentText[] {
    const linkStyle = href ? { link: href, style: "link" } : undefined;
    return nodes.flatMap((node): ContentText[] => {
      switch (node.type) {
        case "text":
          return [
            { text: node.value.replace(/[\u2010-\u2015]/g, "-"), ...linkStyle },
          ];
        case "inlineCode":
          return [{ text: node.value, style: "inlineCode", ...linkStyle }];
        case "break":
          return [{ text: "\n" }];
        case "strong":
          return [{ text: inline(node.children, href), bold: true }];
        case "emphasis":
          return [{ text: inline(node.children, href), italics: true }];
        case "delete":
          return [
            { text: inline(node.children, href), decoration: "lineThrough" },
          ];
        case "link":
        case "linkReference": {
          const link = pdfLink(
            node.type === "link"
              ? node.url
              : (definitions.get(node.identifier) ?? ""),
          );
          return inline(node.children, link);
        }
        case "image":
        case "imageReference":
          return node.alt
            ? [{ text: node.alt, italics: true, ...linkStyle }]
            : [];
        case "footnoteReference":
          return [{ text: `[${node.label ?? node.identifier}]`, sup: true }];
        default:
          return [];
      }
    });
  }

  function block(node: RootContent): Content[] {
    switch (node.type) {
      case "heading":
        return [
          {
            text: inline(node.children),
            style: node.depth <= 2 ? "heading" : "subheading",
            headlineLevel: node.depth,
          },
        ];
      case "paragraph": {
        const offset =
          (node.position?.end.offset ?? Infinity) -
          (node.position?.start.offset ?? 0);
        const lines =
          (node.position?.end.line ?? Infinity) -
          (node.position?.start.line ?? 0);
        return [
          {
            text: inline(node.children),
            margin: [0, 0, 0, 9],
            unbreakable: offset < 320 && lines < 5,
          },
        ];
      }
      case "code":
        return [
          { text: node.value, style: "code", preserveLeadingSpaces: true },
        ];
      case "blockquote":
        return [
          {
            stack: node.children.flatMap(block),
            margin: [13, 0, 0, 7],
            color: "#475569",
          },
        ];
      case "list": {
        const items = node.children.map((item) => ({
          stack: [
            ...(typeof item.checked === "boolean"
              ? [
                  {
                    text: item.checked ? "Complete" : "Pending",
                    style: "inlineCode",
                  },
                ]
              : []),
            ...item.children.flatMap(block),
          ],
        }));
        return node.ordered
          ? [{ ol: items, start: node.start ?? 1 }]
          : [{ ul: items }];
      }
      case "table": {
        const header = node.children[0];
        if (!header?.children.length) return [];
        return [
          {
            layout: "lightHorizontalLines",
            margin: [0, 3, 0, 12],
            table: {
              headerRows: 1,
              widths: header.children.map(() => "*"),
              body: node.children.map((row, index) =>
                header.children.map((_, column) => ({
                  text: inline(row.children[column]?.children ?? []),
                  bold: index === 0,
                  fillColor: index === 0 ? "#eef2ff" : undefined,
                  margin: [3, 3, 3, 3],
                })),
              ),
            },
          },
        ];
      }
      case "footnoteDefinition":
        return [
          {
            stack: [
              { text: `[${node.label ?? node.identifier}]`, bold: true },
              ...node.children.flatMap(block),
            ],
            margin: [0, 4, 0, 4],
          },
        ];
      default:
        return [];
    }
  }

  const [first, ...rest] = tree.children;
  const duplicateTitle =
    first?.type === "heading" &&
    first.depth === 1 &&
    first.children.length === 1 &&
    first.children[0].type === "text" &&
    first.children[0].value.trim().toLowerCase() === repository.toLowerCase();
  return (duplicateTitle ? rest : tree.children).flatMap(block);
}

export async function downloadDocumentationPdf(
  repository: string,
  markdown: string,
  commit?: string,
) {
  const document: TDocumentDefinitions = {
    info: { title: `${repository} - Repository guide`, creator: "CodeLens" },
    pageSize: "A4",
    pageMargins: [48, 48, 48, 45],
    defaultStyle: {
      font: "Roboto",
      fontSize: 10.5,
      lineHeight: 1.25,
      color: "#1e293b",
    },
    styles: {
      label: {
        fontSize: 10,
        bold: true,
        color: "#5b46b2",
        margin: [0, 0, 0, 5],
      },
      title: {
        fontSize: 26,
        bold: true,
        lineHeight: 1.08,
        color: "#15112b",
        margin: [0, 0, 0, 10],
      },
      heading: {
        fontSize: 16,
        bold: true,
        color: "#21164c",
        margin: [0, 13, 0, 6],
      },
      subheading: {
        fontSize: 12,
        bold: true,
        color: "#30265b",
        margin: [0, 9, 0, 4],
      },
      inlineCode: { color: "#463587" },
      code: { fontSize: 9, background: "#f1f5f9", margin: [10, 4, 0, 11] },
      link: { color: "#4338a0", decoration: "underline" },
    },
    content: [
      { text: "CodeLens repository guide", style: "label" },
      { text: repository, style: "title" },
      ...(commit
        ? [
            {
              text: `Source snapshot ${commit.slice(0, 12)}`,
              color: "#475569",
              fontSize: 9,
            },
          ]
        : []),
      ...guideContent(markdown, repository),
    ],
    footer: (page, total) => ({
      columns: [
        { text: "CodeLens" },
        { text: `${page} / ${total}`, alignment: "right" },
      ],
      margin: [48, 10, 48, 0],
      color: "#64748b",
      fontSize: 9,
    }),
    pageBreakBefore: (node, queries) =>
      Boolean(node.headlineLevel && !queries.getFollowingNodesOnPage().length),
  };
  const filename =
    repository.replace(/[^a-z\d._-]+/gi, "-").replace(/^[.-]+|[.-]+$/g, "") ||
    "repository";
  await pdfMake.createPdf(document).download(`${filename}-guide.pdf`);
}
