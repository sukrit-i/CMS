"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  EditableElement,
  WebsiteProjectRepresentation,
  WorkspaceCandidate,
  WprPatchOperation
} from "@webpilot/wpr-schema";

const API_BASE = process.env["NEXT_PUBLIC_API_BASE"] ?? "http://127.0.0.1:4000";

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export default function HomePage() {
  const [repoSource, setRepoSource] = useState("");
  const [branch, setBranch] = useState("main");
  const [githubToken, setGithubToken] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [projectId, setProjectId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<WorkspaceCandidate[]>([]);
  const [wpr, setWpr] = useState<WebsiteProjectRepresentation | null>(null);
  const [activeRoute, setActiveRoute] = useState("/");
  const [previewOrigin, setPreviewOrigin] = useState<string | null>(null);

  const [hoverRects, setHoverRects] = useState<RectBox[]>([]);
  const [selectedRects, setSelectedRects] = useState<RectBox[]>([]);
  const [selectedWpNodeId, setSelectedWpNodeId] = useState<string | null>(null);
  const [draftOps, setDraftOps] = useState<WprPatchOperation[]>([]);

  const [textDraft, setTextDraft] = useState("");
  const [altDraft, setAltDraft] = useState("");
  const [prTitle, setPrTitle] = useState("Update website content via WebPilot AI");
  const [publishedResult, setPublishedResult] = useState<{ prUrl: string; branchName: string } | null>(null);
  const [undoStack, setUndoStack] = useState<WprPatchOperation[][]>([]);
  const [redoStack, setRedoStack] = useState<WprPatchOperation[][]>([]);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [showReview, setShowReview] = useState(false);
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [domainInput, setDomainInput] = useState("");
  const [domainProfile, setDomainProfile] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const allElementsByWpId = useMemo(() => {
    const map = new Map<string, EditableElement>();
    if (!wpr) return map;
    for (const page of wpr.pages) {
      for (const sec of page.sections) {
        for (const el of sec.elements) {
          map.set(el.wpNodeId, el);
        }
      }
    }
    return map;
  }, [wpr]);

  const selectedElement = selectedWpNodeId ? allElementsByWpId.get(selectedWpNodeId) ?? null : null;

  useEffect(() => {
    if (!previewOrigin) return;

    const handleMessage = (event: MessageEvent) => {
      // Strictly reject messages from any origin other than this project's isolated preview server
      if (event.origin !== previewOrigin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;

      if (data["type"] === "WP_ELEMENT_HOVER") {
        setHoverRects((data["rects"] as RectBox[]) ?? []);
      } else if (data["type"] === "WP_ELEMENT_SELECTED") {
        const wpNodeId = String(data["wpNodeId"] ?? "");
        setSelectedWpNodeId(wpNodeId);
        setSelectedRects((data["rects"] as RectBox[]) ?? []);
        const el = allElementsByWpId.get(wpNodeId);
        if (el) {
          if (el.type === "text" && typeof el.currentValue === "string") {
            const existing = draftOps.find((d) => d.elementId === el.elementId && d.type === "update_text");
            setTextDraft(existing && existing.type === "update_text" ? existing.newValue : el.currentValue);
          } else if (el.type === "image" && typeof el.currentValue === "object") {
            const existing = draftOps.find((d) => d.elementId === el.elementId && d.type === "replace_image");
            setAltDraft(
              existing && existing.type === "replace_image" && existing.newAlt !== undefined
                ? existing.newAlt
                : el.currentValue.alt
            );
          }
        }
      } else if (data["type"] === "WP_SELECTION_RECTS_UPDATED") {
        setSelectedRects((data["rects"] as RectBox[]) ?? []);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [previewOrigin, allElementsByWpId, draftOps]);

  async function startPreviewForProject(pid: string) {
    const res = await fetch(`${API_BASE}/api/projects/${pid}/preview/start`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to start preview");
    setPreviewOrigin(data.previewOrigin);
  }

  async function handleConnectRepo(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setPublishedResult(null);
    setLoading(true);
    setStatusMessage("Cloning repository and analyzing website structure...");

    try {
      const res = await fetch(`${API_BASE}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoSource, branch, githubToken: githubToken || undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to connect repo");

      setProjectId(data.projectId ?? data.project?.id);

      if (data.status === "needs_frontend_selection") {
        setCandidates(data.candidates ?? []);
        setStatusMessage("Multiple frontend sites detected — select one to edit.");
      } else {
        setCandidates([]);
        setWpr(data.wpr);
        setActiveRoute(data.wpr.pages[0]?.route ?? "/");
        await startPreviewForProject(data.project.id);
        setStatusMessage(null);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Unknown error");
      setStatusMessage(null);
    } finally {
      setLoading(false);
    }
  }

  async function handlePickFrontend(frontendDir: string) {
    if (!projectId) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`${API_BASE}/api/projects/${projectId}/select-frontend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frontendDir })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Selection failed");
      setWpr(data.wpr);
      setCandidates([]);
      setActiveRoute(data.wpr.pages[0]?.route ?? "/");
      await startPreviewForProject(projectId);
      setStatusMessage(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }

  function postToPreview(payload: Record<string, unknown>) {
    if (!previewOrigin || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(payload, previewOrigin);
  }

  async function handleSaveTextEdit() {
    if (!projectId || !selectedElement || selectedElement.type !== "text") return;
    const oldValue =
      typeof selectedElement.currentValue === "string" ? selectedElement.currentValue : "";

    const op: WprPatchOperation = {
      opId: `op_${Date.now()}`,
      wpNodeId: selectedElement.wpNodeId,
      elementId: selectedElement.elementId,
      type: "update_text",
      filePath: selectedElement.sourceBinding.filePath,
      tagName: selectedElement.tagName,
      segmentIndex: selectedElement.sourceBinding.segmentIndex,
      start: selectedElement.sourceBinding.start,
      end: selectedElement.sourceBinding.end,
      oldValue,
      newValue: textDraft
    };

    postToPreview({
      type: "WP_APPLY_OPTIMISTIC_PATCH",
      wpNodeId: selectedElement.wpNodeId,
      patchType: "update_text",
      newValue: textDraft
    });

    const res = await fetch(`${API_BASE}/api/projects/${projectId}/drafts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(op)
    });
    const data = await res.json();
    if (res.ok) {
      setUndoStack((s) => [...s, draftOps]);
      setRedoStack([]);
      setDraftOps(data.draftOps);
    } else {
      setErrorMessage(data.error || "Failed to save draft");
    }
  }

  function handleUndo() {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const prev = stack[stack.length - 1] ?? [];
      setRedoStack((r) => [...r, draftOps]);
      setDraftOps(prev);
      return stack.slice(0, -1);
    });
  }

  function handleRedo() {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const next = stack[stack.length - 1] ?? [];
      setUndoStack((u) => [...u, draftOps]);
      setDraftOps(next);
      return stack.slice(0, -1);
    });
  }

  async function handlePolishCopy() {
    const res = await fetch(`${API_BASE}/api/ai/assist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "polish_copy", text: textDraft })
    });
    const data = await res.json();
    if (res.ok && typeof data.text === "string") setTextDraft(data.text);
  }

  async function handleDomainCrawl(e: React.FormEvent) {
    e.preventDefault();
    setDomainProfile(null);
    const res = await fetch(`${API_BASE}/api/domain/crawl`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: domainInput })
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMessage(data.error || "Domain crawl failed");
      return;
    }
    setDomainProfile(data.profile.disclaimer);
  }

  async function handleUploadImage(file: File) {
    if (!projectId || !selectedElement || selectedElement.type !== "image") return;
    if (typeof selectedElement.currentValue !== "object") return;

    const form = new FormData();
    form.append("pageFilePath", selectedElement.sourceBinding.filePath);
    form.append("file", file);

    const upRes = await fetch(`${API_BASE}/api/projects/${projectId}/uploads`, {
      method: "POST",
      body: form
    });
    const uploaded = await upRes.json();
    if (!upRes.ok) {
      setErrorMessage(uploaded.error || "Upload failed");
      return;
    }

    const altSpan = selectedElement.sourceBinding.attributeSpans?.["alt"];
    const op: WprPatchOperation = {
      opId: `op_${Date.now()}`,
      wpNodeId: selectedElement.wpNodeId,
      elementId: selectedElement.elementId,
      type: "replace_image",
      filePath: selectedElement.sourceBinding.filePath,
      tagName: "img",
      srcStart: selectedElement.sourceBinding.start,
      srcEnd: selectedElement.sourceBinding.end,
      oldSrc: selectedElement.currentValue.src,
      newSrc: uploaded.srcForPage,
      altStart: altSpan?.start,
      altEnd: altSpan?.end,
      altInsertOffset: selectedElement.sourceBinding.attributeInsertOffset,
      oldAlt: selectedElement.currentValue.alt,
      newAlt: altDraft,
      localUploadId: uploaded.uploadId,
      targetRepoAssetPath: uploaded.targetRepoAssetPath
    };

    postToPreview({
      type: "WP_APPLY_OPTIMISTIC_PATCH",
      wpNodeId: selectedElement.wpNodeId,
      patchType: "replace_image",
      newValue: `${previewOrigin}${uploaded.previewPath}`,
      newAlt: altDraft
    });

    const res = await fetch(`${API_BASE}/api/projects/${projectId}/drafts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(op)
    });
    const data = await res.json();
    if (res.ok) {
      setDraftOps(data.draftOps);
    } else {
      setErrorMessage(data.error || "Failed to save image draft");
    }
  }

  async function handlePublishPr() {
    if (!projectId || draftOps.length === 0) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`${API_BASE}/api/projects/${projectId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: prTitle,
          githubToken: githubToken || undefined
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to publish PR");
      setPublishedResult({ prUrl: data.prUrl, branchName: data.branchName });
      setDraftOps([]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }

  if (!wpr) {
    return (
      <main style={{ maxWidth: 560, margin: "64px auto", padding: 24, background: "#fff", borderRadius: 12, border: "1px solid #e2e8f0" }}>
        <h1 style={{ marginTop: 0, fontSize: 22 }}>WebPilot AI — Connect Website Repo</h1>
        <p style={{ color: "#475569", fontSize: 14 }}>
          Enter a GitHub repository (`owner/repo` or URL) or a local git repo path. WebPilot will auto-detect the frontend directory and launch an isolated preview with zero AI.
          Predesigned template: <code>templates/static-marketing</code>.
        </p>

        <form onSubmit={handleConnectRepo} style={{ display: "grid", gap: 12 }}>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            Repository (GitHub URL, owner/repo, or local git path)
            <input
              required
              value={repoSource}
              onChange={(e) => setRepoSource(e.target.value)}
              placeholder="acme/marketing-site or /tmp/test-site"
              style={{ padding: 10, borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            Branch (use the repo’s real default — e.g. <code>master</code> for wesort/simple-website)
            <input
              required
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="main or master"
              style={{ padding: 10, borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            GitHub Token (required for private repos & opening GitHub PRs)
            <input
              type="password"
              value={githubToken}
              onChange={(e) => setGithubToken(e.target.value)}
              placeholder="ghp_... (optional for local git tests)"
              style={{ padding: 10, borderRadius: 6, border: "1px solid #cbd5e1" }}
            />
          </label>
          <button
            type="submit"
            disabled={loading}
            style={{ padding: "10px 16px", background: "#0f172a", color: "#fff", border: "none", borderRadius: 6, fontWeight: 600 }}
          >
            {loading ? "Analyzing..." : "Connect & Preview"}
          </button>
        </form>

        {statusMessage && <p style={{ marginTop: 12, fontSize: 13, color: "#0369a1" }}>{statusMessage}</p>}
        {errorMessage && <p style={{ marginTop: 12, fontSize: 13, color: "#dc2626" }}>{errorMessage}</p>}

        {candidates.length > 0 && (
          <div style={{ marginTop: 20, borderTop: "1px solid #e2e8f0", paddingTop: 16 }}>
            <h2 style={{ fontSize: 15, marginTop: 0 }}>Select Frontend Directory</h2>
            <div style={{ display: "grid", gap: 8 }}>
              {candidates.map((c) => (
                <button
                  key={c.frontendDir}
                  onClick={() => handlePickFrontend(c.frontendDir)}
                  style={{ textAlign: "left", padding: 10, borderRadius: 6, border: "1px solid #cbd5e1", background: "#f8fafc" }}
                >
                  <strong>{c.frontendDir}</strong> — {c.framework} ({c.reason})
                </button>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleDomainCrawl} style={{ marginTop: 28, borderTop: "1px solid #e2e8f0", paddingTop: 16, display: "grid", gap: 8 }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Domain-only (best-effort, post-MVP)</h2>
          <input
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="example.com"
            style={{ padding: 10, borderRadius: 6, border: "1px solid #cbd5e1" }}
          />
          <button type="submit" style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#f8fafc" }}>
            Crawl frontend profile
          </button>
          {domainProfile && <p style={{ fontSize: 12, color: "#92400e" }}>{domainProfile}</p>}
        </form>
      </main>
    );
  }

  const iframeSrc = previewOrigin ? `${previewOrigin}${activeRoute === "/" ? "/" : activeRoute}` : "";

  return (
    <div style={{ display: "grid", gridTemplateRows: "56px 1fr", height: "100vh" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 16px", background: "#fff", borderBottom: "1px solid #e2e8f0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <strong>WebPilot Studio</strong>
          <span style={{ fontSize: 12, color: "#64748b" }}>frontendDir: {wpr.analysisMeta.frontendDir}</span>
          <select
            value={activeRoute}
            onChange={(e) => setActiveRoute(e.target.value)}
            style={{ padding: "4px 8px", borderRadius: 4, border: "1px solid #cbd5e1" }}
          >
            {wpr.pages.map((p) => (
              <option key={p.pageId} value={p.route}>
                {p.route} ({p.entryFile})
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button onClick={handleUndo} disabled={undoStack.length === 0} style={{ padding: "6px 10px" }}>Undo</button>
          <button onClick={handleRedo} disabled={redoStack.length === 0} style={{ padding: "6px 10px" }}>Redo</button>
          <button onClick={() => setViewport("desktop")} style={{ padding: "6px 10px", fontWeight: viewport === "desktop" ? 700 : 400 }}>Desktop</button>
          <button onClick={() => setViewport("mobile")} style={{ padding: "6px 10px", fontWeight: viewport === "mobile" ? 700 : 400 }}>Mobile</button>
          <button onClick={() => setShowReview(true)} disabled={draftOps.length === 0} style={{ padding: "6px 10px" }}>Review & Publish</button>
          <input
            value={prTitle}
            onChange={(e) => setPrTitle(e.target.value)}
            placeholder="PR Title"
            style={{ padding: "6px 10px", width: 240, borderRadius: 4, border: "1px solid #cbd5e1", fontSize: 13 }}
          />
          <button
            onClick={handlePublishPr}
            disabled={loading || draftOps.length === 0}
            style={{
              padding: "7px 14px",
              background: draftOps.length > 0 ? "#2563eb" : "#94a3b8",
              color: "#fff",
              border: "none",
              borderRadius: 6,
              fontWeight: 600
            }}
          >
            {loading ? "Publishing..." : `Create Pull Request (${draftOps.length})`}
          </button>
        </div>
      </header>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", height: "100%", overflow: "hidden" }}>
        <div style={{ position: "relative", background: "#e2e8f0", overflow: "hidden", display: "grid", placeItems: "center" }}>
          {iframeSrc && (
            <iframe
              ref={iframeRef}
              src={iframeSrc}
              title="WebPilot Preview"
              sandbox="allow-scripts allow-same-origin"
              style={{
                width: viewport === "mobile" ? 390 : "100%",
                height: "100%",
                border: "none",
                background: "#fff",
                boxShadow: viewport === "mobile" ? "0 0 0 1px #94a3b8" : "none"
              }}
            />
          )}
          <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
            {hoverRects.map((r, i) => (
              <div
                key={`hover-${i}`}
                style={{
                  position: "absolute",
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  border: "1px dashed #3b82f6"
                }}
              />
            ))}
            {selectedRects.map((r, i) => (
              <div
                key={`sel-${i}`}
                style={{
                  position: "absolute",
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  border: "2px solid #2563eb",
                  background: "rgba(37, 99, 235, 0.06)"
                }}
              />
            ))}
          </div>
        </div>

        <aside style={{ background: "#fff", borderLeft: "1px solid #e2e8f0", padding: 16, overflowY: "auto" }}>
          {errorMessage && <p style={{ color: "#dc2626", fontSize: 13 }}>{errorMessage}</p>}
          {publishedResult && (
            <div style={{ padding: 12, marginBottom: 12, background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 6, fontSize: 13 }}>
              <strong>Pull Request Created</strong>
              <div>Branch: <code>{publishedResult.branchName}</code></div>
              <div>
                URL:{" "}
                <a href={publishedResult.prUrl} target="_blank" rel="noreferrer">
                  {publishedResult.prUrl}
                </a>
              </div>
            </div>
          )}

          {!selectedElement ? (
            <p style={{ color: "#64748b", fontSize: 14 }}>
              Click any highlighted heading, paragraph, button, or image in the preview to edit it.
            </p>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ fontSize: 12, color: "#475569" }}>
                <strong>&lt;{selectedElement.tagName}&gt;</strong> · <code>{selectedElement.segmentMode}</code>
                <div>File: <code>{selectedElement.sourceBinding.filePath}</code></div>
                <div>Node: <code>{selectedElement.wpNodeId}</code></div>
                <div>
                  Safety:{" "}
                  <span style={{
                    padding: "2px 6px",
                    borderRadius: 999,
                    background: selectedElement.editability.blastRadius === "shared_component" ? "#fee2e2" : "#dcfce7",
                    color: selectedElement.editability.blastRadius === "shared_component" ? "#991b1b" : "#166534"
                  }}>
                    {selectedElement.editability.blastRadius}
                    {selectedElement.editability.blastRadius === "shared_component"
                      ? ` (${selectedElement.editability.sharedRouteCount} pages)`
                      : ""}
                  </span>
                  {" · "}
                  <code>{selectedElement.editability.status}</code>
                </div>
              </div>

              {selectedElement.type === "text" ? (
                <>
                  <textarea
                    rows={4}
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    style={{ width: "100%", padding: 8, borderRadius: 6, border: "1px solid #cbd5e1", fontFamily: "inherit" }}
                  />
                  <button
                    onClick={handleSaveTextEdit}
                    style={{ padding: "8px 12px", background: "#0f172a", color: "#fff", border: "none", borderRadius: 6 }}
                  >
                    Apply Text Update
                  </button>
                  <button onClick={() => void handlePolishCopy()} style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                    AI polish copy (optional)
                  </button>
                </>
              ) : (
                <>
                  <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                    Alt text
                    <input
                      value={altDraft}
                      onChange={(e) => setAltDraft(e.target.value)}
                      style={{ padding: 8, borderRadius: 6, border: "1px solid #cbd5e1" }}
                    />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                    Upload replacement image
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/avif"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleUploadImage(file);
                      }}
                    />
                  </label>
                </>
              )}
            </div>
          )}

          {wpr.envRequirements.length > 0 && (
            <div style={{ marginTop: 24, borderTop: "1px solid #e2e8f0", paddingTop: 12 }}>
              <h3 style={{ fontSize: 13, marginTop: 0 }}>Env placeholders (preview only)</h3>
              {wpr.envRequirements.map((env) => (
                <label key={env.name} style={{ display: "grid", gap: 4, fontSize: 12, marginBottom: 8 }}>
                  {env.name}
                  <input
                    value={envValues[env.name] ?? env.suggestedDummyValue}
                    onChange={(e) => setEnvValues((v) => ({ ...v, [env.name]: e.target.value }))}
                    style={{ padding: 6, borderRadius: 4, border: "1px solid #cbd5e1" }}
                  />
                </label>
              ))}
            </div>
          )}

          {draftOps.length > 0 && (
            <div style={{ marginTop: 24, borderTop: "1px solid #e2e8f0", paddingTop: 12 }}>
              <h3 style={{ fontSize: 13, marginTop: 0 }}>Pending Draft Changes ({draftOps.length})</h3>
              <ul style={{ paddingLeft: 16, fontSize: 12, color: "#334155" }}>
                {draftOps.map((op) => (
                  <li key={op.opId}>
                    <code>{op.type}</code> on <code>{op.filePath}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      {showReview && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", display: "grid", placeItems: "center", zIndex: 50 }}>
          <div style={{ width: "min(720px, 92vw)", background: "#fff", borderRadius: 12, padding: 20 }}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Review & Publish</h2>
            <p style={{ fontSize: 13, color: "#475569" }}>Before/after summary of pending draft operations. Markers never appear in the PR.</p>
            <div style={{ display: "grid", gap: 8, maxHeight: 320, overflow: "auto" }}>
              {draftOps.map((op) => (
                <div key={op.opId} style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 10, fontSize: 12 }}>
                  <strong>{op.type}</strong> · <code>{op.filePath}</code>
                  {op.type === "update_text" ? (
                    <div>
                      <div style={{ color: "#b91c1c" }}>- {op.oldValue}</div>
                      <div style={{ color: "#15803d" }}>+ {op.newValue}</div>
                    </div>
                  ) : (
                    <div>
                      <div style={{ color: "#b91c1c" }}>- {op.oldSrc}</div>
                      <div style={{ color: "#15803d" }}>+ {op.newSrc}</div>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
              <button onClick={() => setShowReview(false)} style={{ padding: "8px 12px" }}>Close</button>
              <button
                onClick={() => {
                  setShowReview(false);
                  void handlePublishPr();
                }}
                style={{ padding: "8px 12px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 6 }}
              >
                Confirm Create PR
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
