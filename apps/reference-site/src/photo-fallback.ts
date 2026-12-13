/**
 * The photo fallback. See ADR-0057.
 *
 * A published photo is a `<picture>`. Its `<source>` lists the photo's
 * responsive copies, and its `<img src>` is the original. When the copy the
 * browser chose fails to load, the browser does not try the `<img src>` by
 * itself. A copy can be missing when a page stays open in a tab and a new
 * deploy removes the copy before a lazy photo asks for it.
 *
 * This script listens for an image error anywhere in the page. When an image
 * in a `<picture>` fails, it points every `<source>` of that picture at the
 * image's own `src`, the original, and drops the `type`. The browser then
 * loads the original. It does this once per image, and marks the image with
 * `data-photo-fallback`, so an original that fails too cannot start a loop.
 *
 * The script is inline, as the page-view beacon is (ADR-0055). A public page
 * has no Content Security Policy (ADR-0049). The page writes the script
 * before its first photo, so the listener is there before any photo loads.
 */
export const photoFallbackScript =
  "(function(){document.addEventListener('error',function(e){" +
  "var i=e.target;" +
  "if(!i||i.nodeName!=='IMG'||i.hasAttribute('data-photo-fallback'))return;" +
  "var p=i.parentNode,o=i.getAttribute('src');" +
  "if(!p||p.nodeName!=='PICTURE'||!o)return;" +
  "i.setAttribute('data-photo-fallback','');" +
  "var s=p.getElementsByTagName('source');" +
  "for(var n=0;n<s.length;n++){s[n].removeAttribute('type');s[n].setAttribute('srcset',o)}" +
  "},true)})();";
