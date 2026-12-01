import jsdom from "jsdom";
const { JSDOM } = jsdom;

const BASE = "https://ns539626.ip-144-217-72.net";
const pages = ["/", "/search", "/results?q=sony", "/results?q=asus", "/results?q=zzzqqq"];

// REEA-1463 — jsdom cannot set a request header here, so the documented
// reserved query parameter is the explicit probe label.
function probeUrl(path) {
  return `${BASE}${path}${path.includes("?") ? "&" : "?"}probe=1`;
}

for (const p of pages) {
  const dom = await JSDOM.fromURL(probeUrl(p), {
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
  });
  await new Promise((res) => {
    dom.window.addEventListener("load", () => setTimeout(res, 4000));
    setTimeout(res, 15000);
  });
  const doc = dom.window.document;
  const hrefs = [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href"));
  const ids = [...doc.querySelectorAll("[id]")].map(e => e.id);
  console.log(`PAGE ${p}`);
  console.log(`  hrefs(${hrefs.length}): ${JSON.stringify([...new Set(hrefs)])}`);
  console.log(`  ids: ${JSON.stringify([...new Set(ids)])}`);
  dom.window.close();
}
