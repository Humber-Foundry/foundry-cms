import {
  visitRichTextBlock,
  type MediaImageDelivery,
  type RichTextDocument,
  type RichTextLinkMark,
  type RichTextParagraph,
  type RichTextText,
} from "@humber-foundry/site-definition";

import { photoSizes, SitePhoto } from "./site-photo";

function Text({ node }: { node: RichTextText }) {
  let content = <>{node.text}</>;
  if (node.marks.includes("bold")) {
    content = <strong>{content}</strong>;
  }
  if (node.marks.includes("italic")) {
    content = <em>{content}</em>;
  }
  const link = node.marks.find(
    (mark): mark is RichTextLinkMark =>
      typeof mark === "object" && mark.type === "link",
  );
  return link === undefined ? content : <a href={link.href}>{content}</a>;
}

function Paragraph({ node }: { node: RichTextParagraph }) {
  return (
    <p>
      {node.children.map((child, index) => (
        <Text key={index} node={child} />
      ))}
    </p>
  );
}

export function RichTextRenderer({
  document,
  headingOffset = 0,
  mediaDelivery = "published",
  mediaAccessToken,
  eagerPhotos = "none",
}: {
  document: RichTextDocument;
  headingOffset?: number;
  mediaDelivery?: MediaImageDelivery;
  mediaAccessToken?: string;
  /**
   * Which photos in the text load at once. Every other photo loads lazily.
   * - `none` — every photo is lazy.
   * - `first` — the first photo, when it is the first photo on the page.
   * - `all` — every photo, when the text is near the top of the page.
   */
  eagerPhotos?: "none" | "first" | "all";
}) {
  const firstPhotoIndex = document.children.findIndex((block) => block.type === "image");
  const photoLoading = (blockIndex: number): "lazy" | "eager" =>
    eagerPhotos === "all" || (eagerPhotos === "first" && blockIndex === firstPhotoIndex)
      ? "eager"
      : "lazy";
  return document.children.map((block, blockIndex) =>
    visitRichTextBlock(block, {
      paragraph: (paragraph) => (
        <Paragraph key={blockIndex} node={paragraph} />
      ),
      heading: (heading) => {
        const renderedLevel = Math.min(6, heading.level + headingOffset);
        const Tag = `h${renderedLevel}` as "h1";
        return (
          <Tag key={blockIndex}>
            {heading.children.map((child, index) => (
              <Text key={index} node={child} />
            ))}
          </Tag>
        );
      },
      blockquote: (blockquote) => (
          <blockquote key={blockIndex}>
            {blockquote.children.map((child, index) => (
              <Paragraph key={index} node={child} />
            ))}
          </blockquote>
        ),
      bulletList: (list) => (
        <ul key={blockIndex}>
          {list.children.map((item, itemIndex) => (
            <li key={itemIndex}>
              <Paragraph node={item.children[0]!} />
            </li>
          ))}
        </ul>
      ),
      orderedList: (list) => (
        <ol key={blockIndex}>
          {list.children.map((item, itemIndex) => (
            <li key={itemIndex}>
              <Paragraph node={item.children[0]!} />
            </li>
          ))}
        </ol>
      ),
      image: (image) => (
        <figure key={blockIndex} className="rich-text-image">
          <SitePhoto
            src={image.src}
            alt={image.alt}
            delivery={mediaDelivery}
            accessToken={mediaAccessToken}
            sizes={photoSizes.blogArticle}
            loading={photoLoading(blockIndex)}
          />
        </figure>
      ),
    }),
  );
}
