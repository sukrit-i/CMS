import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeRepo } from "../analyze-repo.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("jsx analyzer + literal map resolution", () => {
  it("indexes Vite React JSX text and literal .map titles", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wp-jsx-"));
    tempDirs.push(root);
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "demo",
        dependencies: { react: "19.0.0", vite: "6.0.0" }
      }),
      "utf8"
    );
    fs.writeFileSync(path.join(root, "package-lock.json"), "{}", "utf8");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "src/App.tsx"),
      `const features = [{ title: "Fast" }, { title: "Safe" }];
export default function App() {
  return (
    <main>
      <h1>Welcome {unused}</h1>
      <p>Hello world</p>
      {features.map((item) => (
        <span key={item.title}>{item.title}</span>
      ))}
      <Hero title="Launch" />
    </main>
  );
}
function Hero(props: { title: string }) {
  return <h2>{props.title}</h2>;
}
`,
      "utf8"
    );

    const { wpr, detection } = analyzeRepo({ projectId: "jsx1", repoRoot: root });
    expect(detection.selected?.framework).toMatch(/vite-react|unknown/);
    expect(wpr).not.toBeNull();
    const elements = wpr!.pages.flatMap((p) => p.sections.flatMap((s) => s.elements));
    const texts = elements.filter((e) => e.type === "text").map((e) => e.currentValue);
    expect(texts).toContain("Hello world");
    expect(texts).toContain("Fast");
    expect(texts).toContain("Safe");
    expect(texts).toContain("Launch");
  });
});
