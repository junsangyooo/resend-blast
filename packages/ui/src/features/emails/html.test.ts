import { describe, expect, it } from 'vitest';
import { baseName, brokenImages, loadableImages, localImages, replaceLocalImages, sanitizeEmailHtml } from './html';

describe('sanitizeEmailHtml', () => {
  it('removes scripts, frames, forms, handlers and script URLs', () => {
    const src = `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=https://example.net"><script>alert(1)</script><style>p{color:red}</style></head>
<body onload="x()"><p onclick="y()">Hi</p><a href="javascript:alert(1)">a</a><a href=" java\tscript:alert(2)">b</a>
<img src="data:image/svg+xml;base64,AAAA"><iframe title="x"></iframe><form action="https://example.net"><input></form>
<div style="background:url(javascript:alert(3))">d</div><a href="https://example.com/ok">ok</a><img src="images/hero.png"></body></html>`;
    const { html, removed } = sanitizeEmailHtml(src);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).not.toMatch(/<script|<iframe|<form|onload|onclick|javascript|refresh|svg\+xml/i);
    expect(html).toContain('<style>p{color:red}</style>');
    expect(html).toContain('href="https://example.com/ok"');
    expect(html).toContain('src="images/hero.png"');
    expect(removed).toBeGreaterThanOrEqual(9);
  });

  it('names what it removed by kind', () => {
    const { kinds, removed } = sanitizeEmailHtml(
      '<html><head><script>a()</script></head><body onload="t()"><script>b()</script><form action="https://example.net/x"><input name="q"></form><a href="javascript:x()">x</a><iframe></iframe></body></html>',
    );
    expect(kinds).toEqual({ script: 2, form: 1, frame: 1, handler: 1, link: 1 });
    expect(removed).toBe(6);
    expect(sanitizeEmailHtml('<p>ok</p>').kinds).toEqual({});
  });

  it('leaves clean mail unchanged in content', () => {
    const { html, removed } = sanitizeEmailHtml('<html><body><table><tr><td><a href="mailto:hello@example.com">Mail</a></td></tr></table></body></html>');
    expect(removed).toBe(0);
    expect(html).toContain('href="mailto:hello@example.com"');
  });
});

describe('local images', () => {
  const html = '<html><body><img src="images/Hero%20Top.png"><img src="./logo.png?v=2"><img src="https://example.com/a.png"><img src="cid:x"></body></html>';

  it('finds images not on the web', () => {
    expect(localImages(html)).toEqual(['images/Hero%20Top.png', './logo.png?v=2']);
    expect(baseName('images/Hero%20Top.png')).toBe('hero top.png');
    expect(baseName('./logo.png?v=2')).toBe('logo.png');
  });

  it('points them at uploads by file name and lists what is left', () => {
    const r = replaceLocalImages(html, new Map([['hero top.png', 'https://example.com/assets/hero.png']]));
    expect(r.html).toContain('src="https://example.com/assets/hero.png"');
    expect(r.missing).toEqual(['./logo.png?v=2']);
    const none = replaceLocalImages(html, new Map());
    expect(none.html).toBe(html);
  });
});

describe('broken images', () => {
  it('lists sources a recipient cannot load', () => {
    const html = '<body><img src="https://example.com/a.png"><img src="data:image/png;base64,AA"><img src="cid:logo"><img src="images/b.png"><img><img src=" "><img src="file:///Users/me/c.png"></body>';
    expect(brokenImages(html)).toEqual(['images/b.png', '', 'file:///Users/me/c.png']);
    expect(brokenImages('')).toEqual([]);
    expect(loadableImages(html)).toEqual(['https://example.com/a.png', 'data:image/png;base64,AA']);
  });
});
