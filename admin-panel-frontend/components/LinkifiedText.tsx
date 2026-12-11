import { Fragment, type ReactNode } from "react";
import LinkifyIt from "linkify-it";
import tlds from "tlds";

// react-linkify ichida ham aynan shunday sozlangan edi
const linkify = new LinkifyIt().tlds(tlds);

type LinkifiedTextProps = {
  text: string;
  linkClassName?: string;
};

export default function LinkifiedText({
  text,
  linkClassName,
}: LinkifiedTextProps) {
  const matches = linkify.match(text);
  if (!matches) return <>{text}</>;

  const nodes: ReactNode[] = [];
  let last = 0;

  matches.forEach((m, i) => {
    if (m.index > last) {
      nodes.push(
        <Fragment key={`t${i}`}>{text.slice(last, m.index)}</Fragment>
      );
    }
    nodes.push(
      <a key={`a${i}`} href={m.url} className={linkClassName}>
        {m.text}
      </a>
    );
    last = m.lastIndex;
  });

  if (last < text.length) {
    nodes.push(<Fragment key="tail">{text.slice(last)}</Fragment>);
  }

  return <>{nodes}</>;
}
