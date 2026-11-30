// A message HR types for one candidate goes out as text, never as markup.
// Run: npx tsx scripts/emailCandidate.check.ts
import assert from "node:assert";
import { textToHtml } from "../convex/lib/mail";

const P = (s: string) => `<p style="margin: 0px;">${s}</p>`;
assert.equal(textToHtml("Hi Riya,\n\nSee you at 5."), P("Hi Riya,") + P("<br>") + P("See you at 5."));
assert.equal(textToHtml("a\r\nb"), P("a") + P("b"));
assert.equal(
  textToHtml(`<img src=x onerror="alert(1)"> & 'b'`),
  P("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;b&#39;")
);
assert.ok(!textToHtml("</p><script>x</script>").includes("<script>"));

console.log("emailCandidate checks pass");
