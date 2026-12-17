import { describe, it, expect } from "vitest";
import { htmlToText } from "./text-mail";
import { UNSUB_PLACEHOLDER } from "./personalize";

describe("htmlToText", () => {
  it("drops head, style and hidden preheader, keeps link targets", () => {
    const html = `<html><head><title>x</title><style>p{color:red}</style></head><body>
      <div style="display:none; max-height:0">preheader</div>
      <h1>Title</h1><p>Hello&nbsp;<b>there</b> &amp; welcome</p>
      <p><a href="https://example.com/go">Open</a> · <a href="${UNSUB_PLACEHOLDER}">Unsubscribe</a></p>
      <table><tr><td>A</td><td>B</td></tr></table></body></html>`;
    expect(htmlToText(html)).toBe(`Title\n\nHello there & welcome\n\nOpen (https://example.com/go) · Unsubscribe (${UNSUB_PLACEHOLDER})\n\nA B`);
  });

  it("does not repeat a link whose label is the URL, drops mailto targets", () => {
    expect(htmlToText('<a href="https://example.com">https://example.com</a> <a href="mailto:a@example.com">Mail</a>'))
      .toBe("https://example.com Mail");
  });
});
